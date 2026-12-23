import type { SQLiteDatabase } from 'expo-sqlite';
import type { CountLineInput, UpdatePlanRequest } from '../lib/api';
import { defaultUnitFor, pendingVersionId, planUpdateIsNoOp, type PlanVersionFields } from '../lib/commands';
import { ZERO, addQuantities, compareQuantities, subtractQuantity, type Quantity } from '../lib/quantity';

/**
 * The command queue's SQL: what is waiting, what was refused, and what each queued
 * command does to the cached snapshot in the meantime.
 *
 * A command is applied to the local snapshot the moment it is queued — the household
 * decided, and the phone should show that decision before the server has heard it. The
 * snapshot is replaced wholesale on every refresh, so the effects of everything still
 * queued are applied again after each one; a refused command is left out, which is how
 * its effect is undone.
 *
 * A create is the same rule the other way round: the person, medicine or plan is a
 * provisional row under the phone's own id until the server lists it, and a refused
 * create disappears with the next refresh.
 *
 * No expo-crypto here, so the module runs under node for the migration and query checks.
 */

export type CommandRow = {
  idempotencyKey: string;
  kind: string;
  targetId: string;
  medicationId: string | null;
  payload: string;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  /** Set once the server refused the command; null while it is still queued. */
  rejectedCode: string | null;
  rejectedStatus: number | null;
  rejectedAt: string | null;
  medicationName: string | null;
  personName: string | null;
  packageLabel: string | null;
  packageOrdinal: number | null;
};

/** Queued or refused commands, oldest first, with the names the screens show. */
export async function listCommands(db: SQLiteDatabase, which: 'queued' | 'rejected'): Promise<CommandRow[]> {
  return db.getAllAsync<CommandRow>(
    `SELECT c.idempotency_key AS idempotencyKey, c.kind, c.target_id AS targetId,
            c.medication_id AS medicationId, c.payload, c.created_at AS createdAt,
            c.attempts, c.last_error AS lastError,
            c.rejected_code AS rejectedCode, c.rejected_status AS rejectedStatus, c.rejected_at AS rejectedAt,
            m.name AS medicationName, coalesce(pp.name, pc.name) AS personName,
            pk.label AS packageLabel, pk.ordinal AS packageOrdinal
       FROM commands c
       LEFT JOIN medications m ON m.id = c.medication_id
       LEFT JOIN plans pl      ON pl.id = c.target_id AND c.kind LIKE 'plan.%'
       LEFT JOIN people pp     ON pp.id = pl.person_id
       LEFT JOIN people pc     ON pc.id = c.target_id AND c.kind LIKE 'person.%'
       LEFT JOIN packages pk   ON (pk.id = c.target_id AND c.kind LIKE 'package.%')
                               OR (pk.active_loan_id = c.target_id AND c.kind = 'loan.return')
      WHERE c.rejected_at IS ${which === 'queued' ? '' : 'NOT '}NULL
      ORDER BY c.created_at`,
  );
}

/** How many commands are still waiting for the server. */
export async function queuedCommandCount(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    'SELECT count(*) AS count FROM commands WHERE rejected_at IS NULL',
  );
  return row?.count ?? 0;
}

/**
 * What the command will do, done to the snapshot now.
 *
 * Only what the phone can know is written: a pause flips the plan and drops its due
 * rows (the server would list none for a paused plan); a pin moves the badge; marking a
 * box lost or disposed empties it and takes its amount off the medicine's total, as the
 * server's ledger entry will. Added stock has no local shape until the server names the
 * boxes, so it waits as a pending card instead. A stock-source correction moves the dose's
 * amount from one box (or the loose stock) to another and leaves the total alone, as the
 * server's reversal and re-charge do.
 */
export async function applyLocalEffect(db: SQLiteDatabase, command: Pick<CommandRow, 'kind' | 'targetId' | 'payload'>): Promise<void> {
  const body = JSON.parse(command.payload) as Record<string, unknown>;

  switch (command.kind) {
    case 'plan.pause': {
      const paused = body.isPaused ? 1 : 0;
      await db.runAsync('UPDATE plans SET is_paused = ? WHERE id = ?', paused, command.targetId);
      if (paused) {
        await db.runAsync('DELETE FROM due_doses WHERE plan_id = ?', command.targetId);
      }
      return;
    }

    case 'package.pin': {
      await db.runAsync(
        'UPDATE packages SET is_pinned = 0 WHERE medication_id = (SELECT medication_id FROM packages WHERE id = ?)',
        command.targetId,
      );
      await db.runAsync('UPDATE packages SET is_pinned = 1 WHERE id = ?', command.targetId);
      return;
    }

    case 'package.retire': {
      const box = await db.getFirstAsync<{
        medicationId: string;
        state: string;
        remainingNumerator: number;
        remainingDenominator: number;
      }>(
        `SELECT medication_id AS medicationId, state,
                remaining_numerator AS remainingNumerator, remaining_denominator AS remainingDenominator
           FROM packages WHERE id = ?`,
        command.targetId,
      );

      // Already retired in the snapshot: nothing left to take off.
      if (!box || (box.state !== 'Sealed' && box.state !== 'Opened')) {
        return;
      }

      const medication = await db.getFirstAsync<{
        totalNumerator: number;
        totalDenominator: number;
        packageCount: number;
      }>(
        `SELECT total_numerator AS totalNumerator, total_denominator AS totalDenominator,
                package_count AS packageCount
           FROM medications WHERE id = ?`,
        box.medicationId,
      );

      if (medication) {
        const total = subtractQuantity(
          { numerator: medication.totalNumerator, denominator: medication.totalDenominator },
          { numerator: box.remainingNumerator, denominator: box.remainingDenominator },
        );
        const clamped = compareQuantities(total, ZERO) < 0 ? ZERO : total;

        await db.runAsync(
          'UPDATE medications SET total_numerator = ?, total_denominator = ?, package_count = max(0, package_count - 1) WHERE id = ?',
          clamped.numerator,
          clamped.denominator,
          box.medicationId,
        );
      }

      await db.runAsync(
        `UPDATE packages SET state = ?, is_pinned = 0, remaining_numerator = 0, remaining_denominator = 1
          WHERE id = ?`,
        String(body.state ?? 'Lost'),
        command.targetId,
      );
      return;
    }

    case 'plan.end': {
      const endsOn = String(body.endsOn ?? '');
      await db.runAsync('UPDATE plans SET effective_to = ? WHERE id = ?', endsOn, command.targetId);
      // Days after the last day are no longer owed; the last day itself still is.
      await db.runAsync('DELETE FROM due_doses WHERE plan_id = ? AND local_date > ?', command.targetId, endsOn);
      return;
    }

    case 'plan.restart': {
      // On the server a restart appends a version that starts on the day, and the ended
      // version keeps governing until then, so the days in between still ask for nothing.
      // The same here: the latest version goes to the history (already there when the
      // server listed it) and the plan row becomes the new one, under a pending id until
      // the server names it.
      const current = await db.getFirstAsync<{
        versionId: string;
        versionNumber: number;
        doseNumerator: number;
        doseDenominator: number;
        kind: string;
        pattern: string;
        weekdayMask: number | null;
        intervalDays: number | null;
        dayOfMonth: number | null;
        intervalMonths: number | null;
        effectiveFrom: string | null;
        effectiveTo: string | null;
        localTime: string | null;
        timeZoneId: string;
        isPaused: number;
      }>(
        `SELECT version_id AS versionId, version_number AS versionNumber,
                dose_numerator AS doseNumerator, dose_denominator AS doseDenominator, kind, pattern,
                weekday_mask AS weekdayMask, interval_days AS intervalDays,
                day_of_month AS dayOfMonth, interval_months AS intervalMonths,
                effective_from AS effectiveFrom, effective_to AS effectiveTo,
                local_time AS localTime, time_zone_id AS timeZoneId, is_paused AS isPaused
           FROM plans WHERE id = ?`,
        command.targetId,
      );

      if (!current) {
        return;
      }

      await db.runAsync(
        `INSERT OR IGNORE INTO plan_versions (
           version_id, plan_id, version_number, dose_numerator, dose_denominator, kind, pattern,
           weekday_mask, interval_days, day_of_month, interval_months, effective_from, effective_to,
           local_time, time_zone_id, is_paused
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        current.versionId,
        command.targetId,
        current.versionNumber,
        current.doseNumerator,
        current.doseDenominator,
        current.kind,
        current.pattern,
        current.weekdayMask,
        current.intervalDays,
        current.dayOfMonth,
        current.intervalMonths,
        current.effectiveFrom,
        current.effectiveTo,
        current.localTime,
        current.timeZoneId,
        current.isPaused,
      );
      await db.runAsync(
        `UPDATE plans SET version_id = ?, version_number = version_number + 1,
                          effective_from = ?, effective_to = NULL, is_paused = 0
          WHERE id = ?`,
        `pending:${command.targetId}`,
        String(body.startsOn ?? ''),
        command.targetId,
      );
      return;
    }

    case 'package.unpin': {
      await db.runAsync('UPDATE packages SET is_pinned = 0 WHERE id = ?', command.targetId);
      return;
    }

    case 'package.reinstate': {
      const box = await db.getFirstAsync<{
        medicationId: string;
        ordinal: number;
        state: string;
        capacityNumerator: number;
        capacityDenominator: number;
      }>(
        `SELECT medication_id AS medicationId, ordinal, state,
                capacity_numerator AS capacityNumerator, capacity_denominator AS capacityDenominator
           FROM packages WHERE id = ?`,
        command.targetId,
      );

      if (!box || box.state === 'Sealed' || box.state === 'Opened') {
        return;
      }

      // What the retirement took out, from the cached ledger: the latest loss or disposal
      // of this box. The server puts exactly that back; so does the phone, when it knows it.
      const taken = await db.getFirstAsync<{ numerator: number; denominator: number }>(
        `SELECT quantity_numerator AS numerator, quantity_denominator AS denominator
           FROM activity_entries
          WHERE kind = 'inventory' AND medication_id = ? AND package_label = ? AND detail IN ('Loss', 'Dispose')
          ORDER BY recorded_at DESC LIMIT 1`,
        box.medicationId,
        box.ordinal,
      );
      const restored: Quantity =
        taken && taken.numerator < 0 ? { numerator: -taken.numerator, denominator: taken.denominator } : ZERO;
      const capacity: Quantity = { numerator: box.capacityNumerator, denominator: box.capacityDenominator };

      await db.runAsync(
        'UPDATE packages SET state = ?, remaining_numerator = ?, remaining_denominator = ? WHERE id = ?',
        compareQuantities(restored, capacity) < 0 ? 'Opened' : 'Sealed',
        restored.numerator,
        restored.denominator,
        command.targetId,
      );

      const medication = await db.getFirstAsync<{ totalNumerator: number; totalDenominator: number }>(
        'SELECT total_numerator AS totalNumerator, total_denominator AS totalDenominator FROM medications WHERE id = ?',
        box.medicationId,
      );

      if (medication) {
        const total = addQuantities([
          { numerator: medication.totalNumerator, denominator: medication.totalDenominator },
          restored,
        ]);
        await db.runAsync(
          'UPDATE medications SET total_numerator = ?, total_denominator = ?, package_count = package_count + 1 WHERE id = ?',
          total.numerator,
          total.denominator,
          box.medicationId,
        );
      }
      return;
    }

    case 'package.update': {
      const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : null);
      await db.runAsync(
        `UPDATE packages SET label = ?, coverage = ?, expires_on = ?, acquired_on = ?, lot_number = ?,
                             barcode = ?, source = ?, storage_location = ?, note = ?
          WHERE id = ?`,
        text(body.label),
        text(body.coverage),
        text(body.expiresOn),
        text(body.acquiredOn),
        text(body.lotNumber),
        text(body.barcode),
        text(body.source),
        text(body.storageLocation),
        text(body.note),
        command.targetId,
      );
      return;
    }

    case 'package.assign': {
      const personId = typeof body.personId === 'string' ? body.personId : null;
      await db.runAsync(
        'UPDATE packages SET owner_person_id = ?, holder_person_id = ? WHERE id = ?',
        personId,
        personId,
        command.targetId,
      );
      return;
    }

    case 'package.lend': {
      // The loan's id is the server's to give; until it has, the box shows as on loan
      // and cannot be returned from the phone.
      await db.runAsync(
        "UPDATE packages SET holder_person_id = ?, active_loan_id = 'pending' WHERE id = ?",
        String(body.borrowerPersonId ?? ''),
        command.targetId,
      );
      return;
    }

    case 'loan.return': {
      await db.runAsync(
        'UPDATE packages SET holder_person_id = owner_person_id, active_loan_id = NULL WHERE id = ?',
        String(body.packageId ?? ''),
      );
      return;
    }

    // A correction is reconciled exactly like a count: the server measures each line
    // against the balance now and sets it to what was typed. Both set values, so applying
    // one again after a refresh lands on the same numbers.
    case 'inventory.count':
    case 'inventory.revise': {
      // The server reconciles each line to what was found: a box line sets that box and
      // moves the medicine's total by the difference; a whole-medicine line sets the
      // total (the ledger entry lands on the loose stock). Done here the same way.
      const lines = Array.isArray(body.lines) ? (body.lines as CountLineInput[]) : [];

      for (const line of lines) {
        const observed: Quantity = { numerator: line.observedNumerator, denominator: line.observedDenominator || 1 };

        if (line.packageId) {
          const box = await db.getFirstAsync<{ medicationId: string; remainingNumerator: number; remainingDenominator: number }>(
            `SELECT medication_id AS medicationId, remaining_numerator AS remainingNumerator,
                    remaining_denominator AS remainingDenominator
               FROM packages WHERE id = ?`,
            line.packageId,
          );

          if (!box) {
            continue;
          }

          const medication = await db.getFirstAsync<{ totalNumerator: number; totalDenominator: number }>(
            'SELECT total_numerator AS totalNumerator, total_denominator AS totalDenominator FROM medications WHERE id = ?',
            box.medicationId,
          );

          if (medication) {
            const difference = subtractQuantity(observed, {
              numerator: box.remainingNumerator,
              denominator: box.remainingDenominator,
            });
            const total = addQuantities([
              { numerator: medication.totalNumerator, denominator: medication.totalDenominator },
              difference,
            ]);
            const clamped = compareQuantities(total, ZERO) < 0 ? ZERO : total;

            await db.runAsync(
              'UPDATE medications SET total_numerator = ?, total_denominator = ? WHERE id = ?',
              clamped.numerator,
              clamped.denominator,
              box.medicationId,
            );
          }

          await db.runAsync(
            'UPDATE packages SET remaining_numerator = ?, remaining_denominator = ? WHERE id = ?',
            observed.numerator,
            observed.denominator,
            line.packageId,
          );
        } else {
          await db.runAsync(
            'UPDATE medications SET total_numerator = ?, total_denominator = ? WHERE id = ?',
            observed.numerator,
            observed.denominator,
            line.medicationDefinitionId,
          );
        }
      }
      return;
    }

    // The creates: a provisional row under the phone's own id. OR IGNORE, because a
    // refresh after a send whose answer was lost already lists the row under that id.
    case 'person.create': {
      await db.runAsync(
        'INSERT OR IGNORE INTO people (id, name, is_archived) VALUES (?, ?, 0)',
        command.targetId,
        String(body.name ?? ''),
      );
      return;
    }

    case 'medication.create': {
      const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
      const count = (value: unknown) => (typeof value === 'number' ? value : null);
      // The form too: the server keeps nothing else for a phone's create, so the
      // provisional row is complete and can be edited before it has synced.
      await db.runAsync(
        `INSERT OR IGNORE INTO medications (
           id, name, strength, unit, is_archived, total_numerator, total_denominator, package_count, coverage,
           default_capacity_numerator, default_capacity_denominator, form
         ) VALUES (?, ?, ?, ?, 0, 0, 1, 0, ?, ?, ?, ?)`,
        command.targetId,
        String(body.name ?? ''),
        text(body.strength),
        text(body.unit) ?? defaultUnitFor(String(body.form ?? '')),
        text(body.coverage),
        count(body.defaultPackageCapacityNumerator),
        count(body.defaultPackageCapacityDenominator),
        text(body.form),
      );
      return;
    }

    // The edits and archives. Each is a plain overwrite, so applying it again after a
    // refresh lands on the same row.
    case 'person.update': {
      await db.runAsync('UPDATE people SET name = ? WHERE id = ?', String(body.name ?? ''), command.targetId);
      return;
    }

    case 'person.archive': {
      // The server's cascade: every plan of theirs is paused, ended ones included, and
      // nothing is deleted. A paused plan owes no doses, as with a pause.
      await db.runAsync('UPDATE people SET is_archived = 1 WHERE id = ?', command.targetId);
      await db.runAsync('UPDATE plans SET is_paused = 1 WHERE person_id = ?', command.targetId);
      await db.runAsync(
        'DELETE FROM due_doses WHERE plan_id IN (SELECT id FROM plans WHERE person_id = ?)',
        command.targetId,
      );
      return;
    }

    case 'person.restore': {
      // Their plans stay paused, as on the server: each is resumed on its own.
      await db.runAsync('UPDATE people SET is_archived = 0 WHERE id = ?', command.targetId);
      return;
    }

    case 'medication.update': {
      const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value : null);
      const count = (value: unknown) => (typeof value === 'number' ? value : null);
      const list = (value: unknown) => JSON.stringify(Array.isArray(value) ? value : []);
      const form = text(body.form);
      await db.runAsync(
        `UPDATE medications SET name = ?, strength = ?, unit = ?, form = ?, coverage = ?,
                                default_capacity_numerator = ?, default_capacity_denominator = ?,
                                brand = ?, manufacturer = ?, active_ingredients = ?, category = ?, tags = ?, notes = ?,
                                caution_do_not_take_with = ?, caution_foods_to_avoid = ?, caution_things_to_do = ?,
                                caution_things_to_avoid = ?, caution_warning = ?, do_not_take_with_tags = ?
          WHERE id = ?`,
        String(body.name ?? ''),
        text(body.strength),
        text(body.unit) ?? defaultUnitFor(form ?? ''),
        form,
        text(body.coverage),
        count(body.defaultPackageCapacityNumerator),
        count(body.defaultPackageCapacityNumerator) === null ? null : count(body.defaultPackageCapacityDenominator) ?? 1,
        text(body.brand),
        text(body.manufacturer),
        list(body.activeIngredients),
        text(body.category),
        list(body.tags),
        text(body.notes),
        text(body.cautionDoNotTakeWith),
        text(body.cautionFoodsToAvoid),
        text(body.cautionThingsToDo),
        text(body.cautionThingsToAvoid),
        text(body.cautionWarning),
        list(body.doNotTakeWithTags),
        command.targetId,
      );
      return;
    }

    case 'medication.archive': {
      // As for a person: the plans for this medicine are paused, ended ones included.
      await db.runAsync('UPDATE medications SET is_archived = 1 WHERE id = ?', command.targetId);
      await db.runAsync('UPDATE plans SET is_paused = 1 WHERE medication_id = ?', command.targetId);
      await db.runAsync(
        'DELETE FROM due_doses WHERE plan_id IN (SELECT id FROM plans WHERE medication_id = ?)',
        command.targetId,
      );
      return;
    }

    case 'medication.restore': {
      await db.runAsync('UPDATE medications SET is_archived = 0 WHERE id = ?', command.targetId);
      return;
    }

    case 'plan.create': {
      const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
      const count = (value: unknown) => (typeof value === 'number' ? value : null);
      // The version id is the server's to give; marked until it has, so nothing reads
      // the provisional plan as a version a dose could be recorded against. The phone's
      // create sends no minimum gap and no instructions, so their null is the truth and
      // the provisional plan can be edited before it has synced.
      await db.runAsync(
        `INSERT OR IGNORE INTO plans (
           id, version_id, person_id, medication_id, dose_numerator, dose_denominator,
           kind, pattern, weekday_mask, interval_days, day_of_month, interval_months,
           effective_from, effective_to, local_time, time_zone_id, day_period, meal_relation, is_paused,
           details_cached
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
        command.targetId,
        `pending:${command.targetId}`,
        String(body.personId ?? ''),
        String(body.medicationDefinitionId ?? ''),
        count(body.doseNumerator) ?? 1,
        count(body.doseDenominator) ?? 1,
        body.kind === 'AsNeeded' ? 'AsNeeded' : 'Scheduled',
        text(body.pattern) ?? 'Daily',
        count(body.weekdayMask),
        count(body.intervalDays),
        count(body.dayOfMonth),
        count(body.intervalMonths),
        text(body.effectiveFrom),
        text(body.effectiveTo),
        text(body.localTime),
        text(body.timeZoneId) ?? 'UTC',
        text(body.dayPeriod),
        text(body.mealRelation),
      );
      return;
    }

    case 'plan.update': {
      // On the server an edit appends a version that governs from its start, and the
      // version it replaces keeps every day before. The same here, as a restart does: the
      // latest version goes to the history and the plan row becomes the new one, under a
      // pending id of its own number until the server names it. The pause rides forward,
      // and the person and medicine stay — the phone's edit never changes either.
      const update = body as unknown as UpdatePlanRequest;
      const current = await db.getFirstAsync<PlanVersionFields & { versionId: string; versionNumber: number; isPaused: number }>(
        `SELECT version_id AS versionId, version_number AS versionNumber,
                dose_numerator AS doseNumerator, dose_denominator AS doseDenominator, kind, pattern,
                weekday_mask AS weekdayMask, interval_days AS intervalDays,
                day_of_month AS dayOfMonth, interval_months AS intervalMonths,
                effective_from AS effectiveFrom, effective_to AS effectiveTo,
                local_time AS localTime, time_zone_id AS timeZoneId,
                day_period AS dayPeriod, meal_relation AS mealRelation,
                minimum_interval_minutes AS minimumIntervalMinutes, instructions,
                is_paused AS isPaused
           FROM plans WHERE id = ?`,
        command.targetId,
      );

      // Gone (deleted, or a refused create), or already this version: the server's no-op,
      // so applying the edit again after a refresh that lists its version stacks nothing.
      if (!current || planUpdateIsNoOp(current, update)) {
        return;
      }

      await db.runAsync(
        `INSERT OR IGNORE INTO plan_versions (
           version_id, plan_id, version_number, dose_numerator, dose_denominator, kind, pattern,
           weekday_mask, interval_days, day_of_month, interval_months, effective_from, effective_to,
           local_time, time_zone_id, is_paused
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        current.versionId,
        command.targetId,
        current.versionNumber,
        current.doseNumerator,
        current.doseDenominator,
        current.kind,
        current.pattern,
        current.weekdayMask,
        current.intervalDays,
        current.dayOfMonth,
        current.intervalMonths,
        current.effectiveFrom,
        current.effectiveTo,
        current.localTime,
        current.timeZoneId,
        current.isPaused,
      );

      const instructions =
        typeof update.instructions === 'string' && update.instructions.trim() !== '' ? update.instructions.trim() : null;
      await db.runAsync(
        `UPDATE plans SET version_id = ?, version_number = ?,
                          dose_numerator = ?, dose_denominator = ?, kind = ?, pattern = ?,
                          weekday_mask = ?, interval_days = ?, day_of_month = ?, interval_months = ?,
                          effective_from = ?, effective_to = ?, local_time = ?, time_zone_id = ?,
                          day_period = ?, meal_relation = ?, minimum_interval_minutes = ?, instructions = ?,
                          details_cached = 1
          WHERE id = ?`,
        pendingVersionId(command.targetId, current.versionNumber + 1),
        current.versionNumber + 1,
        update.doseNumerator,
        update.doseDenominator,
        update.kind === 'AsNeeded' ? 'AsNeeded' : 'Scheduled',
        update.pattern,
        update.weekdayMask ?? null,
        update.intervalDays ?? null,
        update.dayOfMonth ?? null,
        update.intervalMonths ?? null,
        update.effectiveFrom ?? null,
        update.effectiveTo ?? null,
        update.localTime ?? null,
        update.timeZoneId,
        update.dayPeriod ?? null,
        update.mealRelation ?? null,
        update.minimumIntervalMinutes ?? null,
        instructions,
        command.targetId,
      );

      // The scheduled due rows from the new start belong to the version it supersedes; a
      // dose recorded against one after the edit reaches the server would be refused as
      // superseded. One already recorded, here or on the server, stays where it is. The
      // next sync lists the new version's own. The as-needed row stays: it is Today's only
      // way to offer the dose, and the server takes an as-needed dose against an older
      // version, since only a scheduled slot can be superseded.
      await db.runAsync(
        `DELETE FROM due_doses
          WHERE plan_id = ? AND local_date >= ? AND recorded_outcome IS NULL
            AND scheduled_for IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM local_doses l
                             WHERE l.plan_version_id = due_doses.plan_version_id
                               AND l.scheduled_for IS due_doses.scheduled_for)`,
        command.targetId,
        update.effectiveFrom ?? '',
      );
      return;
    }

    case 'plan.delete': {
      // A plan made by mistake leaves every list, its history with it, as the server's
      // workspace drops it. Doses already recorded stay: they are local rows and queued
      // sends, which go first, in order, and History keeps them. Applied again after each
      // refresh until the server has the delete.
      await db.runAsync('DELETE FROM plans WHERE id = ?', command.targetId);
      await db.runAsync('DELETE FROM plan_versions WHERE plan_id = ?', command.targetId);
      await db.runAsync('DELETE FROM due_doses WHERE plan_id = ?', command.targetId);
      return;
    }

    case 'allocation.correct': {
      // Idempotent by the allocation row: the move is made once and the row replaced by a
      // pending one, so a second application finds nothing to move. A refresh writes the
      // server's row back only while the server has not made the correction; once it has,
      // the feed lists the replacement instead and nothing is moved twice.
      const allocation = await db.getFirstAsync<{
        administrationEventId: string;
        packageId: string | null;
        numerator: number;
        denominator: number;
      }>(
        `SELECT administration_event_id AS administrationEventId, package_id AS packageId,
                quantity_numerator AS numerator, quantity_denominator AS denominator
           FROM activity_allocations WHERE id = ?`,
        command.targetId,
      );

      if (!allocation) {
        return;
      }

      const amount: Quantity = { numerator: allocation.numerator, denominator: allocation.denominator };
      const toPackageId = body.target === 'SpecificPackage' && typeof body.packageId === 'string' ? body.packageId : null;
      if (toPackageId === allocation.packageId) {
        return;
      }

      type Box = { id: string; medicationId: string; ordinal: number; state: string; remainingNumerator: number; remainingDenominator: number };
      const readBox = (id: string) =>
        db.getFirstAsync<Box>(
          `SELECT id, medication_id AS medicationId, ordinal, state,
                  remaining_numerator AS remainingNumerator, remaining_denominator AS remainingDenominator
             FROM packages WHERE id = ?`,
          id,
        );
      const inUse = (box: Box | null): box is Box => box !== null && (box.state === 'Sealed' || box.state === 'Opened');
      const remainingOf = (box: Box): Quantity => ({ numerator: box.remainingNumerator, denominator: box.remainingDenominator });

      // A source the phone cannot see as in use moves nothing: the server refuses that
      // correction (`source_retired`) and History does not offer it, so the two agree. A
      // target that would go below zero is likewise the server's refusal to give.
      const from = allocation.packageId === null ? null : await readBox(allocation.packageId);
      if (allocation.packageId !== null && !inUse(from)) {
        return;
      }

      const to = toPackageId === null ? null : await readBox(toPackageId);
      if (toPackageId !== null && (!inUse(to) || compareQuantities(remainingOf(to), amount) < 0)) {
        return;
      }

      if (toPackageId === null) {
        // The loose stock is what no sealed or opened box holds; it must cover the amount.
        const medicationId = from?.medicationId ?? null;
        const medication = medicationId
          ? await db.getFirstAsync<{ totalNumerator: number; totalDenominator: number }>(
              'SELECT total_numerator AS totalNumerator, total_denominator AS totalDenominator FROM medications WHERE id = ?',
              medicationId,
            )
          : null;
        const boxes = medicationId
          ? await db.getAllAsync<{ numerator: number; denominator: number }>(
              `SELECT remaining_numerator AS numerator, remaining_denominator AS denominator
                 FROM packages WHERE medication_id = ? AND state IN ('Sealed', 'Opened')`,
              medicationId,
            )
          : [];
        const loose = medication
          ? subtractQuantity({ numerator: medication.totalNumerator, denominator: medication.totalDenominator }, addQuantities(boxes))
          : ZERO;
        if (compareQuantities(loose, amount) < 0) {
          return;
        }
      }

      if (from) {
        const credited = addQuantities([remainingOf(from), amount]);
        await db.runAsync(
          'UPDATE packages SET remaining_numerator = ?, remaining_denominator = ? WHERE id = ?',
          credited.numerator,
          credited.denominator,
          from.id,
        );
      }

      if (to) {
        const charged = subtractQuantity(remainingOf(to), amount);
        // A sealed box the dose now comes out of is opened, as the server opens it.
        await db.runAsync(
          `UPDATE packages SET remaining_numerator = ?, remaining_denominator = ?,
                               state = CASE state WHEN 'Sealed' THEN 'Opened' ELSE state END
            WHERE id = ?`,
          charged.numerator,
          charged.denominator,
          to.id,
        );
      }

      // The medicine's total is unchanged by construction: the loose stock is the total
      // less the boxes, so a move between a box and the loose stock conserves it too.
      await db.runAsync('DELETE FROM activity_allocations WHERE id = ?', command.targetId);
      await db.runAsync(
        `INSERT OR REPLACE INTO activity_allocations (
           id, administration_event_id, package_id, package_label, quantity_numerator, quantity_denominator
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        `pending:${command.targetId}`,
        allocation.administrationEventId,
        toPackageId,
        to ? to.ordinal : null,
        amount.numerator,
        amount.denominator,
      );
      return;
    }

    default:
      return;
  }
}

/** Re-applies every queued command's effect, in order, over a freshly written snapshot. */
export async function applyQueuedEffects(db: SQLiteDatabase): Promise<void> {
  const queued = await db.getAllAsync<Pick<CommandRow, 'kind' | 'targetId' | 'payload'>>(
    `SELECT kind, target_id AS targetId, payload FROM commands WHERE rejected_at IS NULL ORDER BY created_at`,
  );

  for (const command of queued) {
    await applyLocalEffect(db, command);
  }
}
