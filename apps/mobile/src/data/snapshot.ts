import type { SQLiteDatabase } from 'expo-sqlite';
import {
  api,
  type ActivityResponse,
  type ApiConfig,
  type CountSession,
  type DoseConflict,
  type RecurrencePattern,
  type TodayResponse,
  type WorkspaceResponse,
} from '../lib/api';
import { ZERO, addQuantities, compareQuantities, formatQuantity, subtractQuantity, type Quantity } from '../lib/quantity';
import type { MedicationDetails } from '../lib/commands';
import type { PlanShape } from '../lib/plans';
import type { ReminderPlan } from '../notifications/reminders';
import { governedVersions } from '../notifications/schedule';
import { applyQueuedEffects, listCommands, type CommandRow } from './command-queue';
import { META, readMeta, writeMeta } from './database';

/**
 * The cached view of what the server last said, plus the overlay of what this device
 * knows and the server has not acknowledged yet.
 */

export type LocalDueDose = {
  planVersionId: string;
  planId: string;
  personId: string;
  personName: string;
  medicationId: string;
  medicationName: string;
  unit: string;
  dose: Quantity;
  kind: 'Scheduled' | 'AsNeeded';
  localTime: string | null;
  dayPeriod: string | null;
  mealRelation: string | null;
  scheduledFor: string | null;
  hasEnoughStock: boolean;
  /** The server's "do not take with" warnings for this row. Shown, never enforced. */
  conflicts: DoseConflict[];
  /** What the server recorded, if anything. */
  serverOutcome: string | null;
  /** What this device recorded and has not had acknowledged. */
  localOutcome: string | null;
  localDoseId: string | null;
  /** True when this device and the server disagree about the same slot. */
  isConflicted: boolean;
  /** True while the local record is still queued. */
  isPending: boolean;
};

export type MedicationStock = {
  id: string;
  name: string;
  strength: string | null;
  unit: string;
  total: Quantity;
  packageCount: number;
};

export type PackageOption = {
  id: string;
  medicationId: string;
  ordinal: number;
  state: string;
  remaining: Quantity;
  capacity: Quantity;
  isPinned: boolean;
};

/**
 * Replaces the cached snapshot with a fresh server read.
 *
 * Only snapshot tables are touched. `local_doses`, `outbox`, `rejections` and
 * `reminders` are left alone: they hold what the server has not confirmed, and a
 * refresh must never be able to lose them.
 */
export async function refreshSnapshot(
  db: SQLiteDatabase,
  config: ApiConfig,
  householdId: string,
  localDate: string,
  now: string,
): Promise<void> {
  const [workspace, today, activity, counts] = await Promise.all([
    api.workspace(config, householdId),
    api.today(config, householdId, localDate),
    api.activity(config, householdId),
    // Past counts are a side read: when only they fail, the refresh still lands and the
    // last list stays cached. A stale "may be corrected" is refused by the server and shown.
    api.countSessions(config, householdId).catch(() => null),
  ]);

  await db.withTransactionAsync(async () => {
    await db.execAsync(
      'DELETE FROM people; DELETE FROM medications; DELETE FROM packages; DELETE FROM plans; DELETE FROM plan_versions; DELETE FROM due_doses; DELETE FROM activity_entries; DELETE FROM activity_allocations;',
    );

    await writePeople(db, workspace);
    await writeMedications(db, workspace);
    await writePlans(db, workspace);
    await writeDue(db, today, localDate);
    await writeActivity(db, activity);
    if (counts) {
      // In the same transaction as the stock, so "may be corrected" matches the numbers shown.
      await writeMeta(db, META.countSessions, JSON.stringify({ fetchedAt: now, sessions: counts.sessions }));
    }

    // What this device decided and the server has not heard yet goes back on top.
    await applyQueuedEffects(db);
  });

  await writeMeta(db, META.lastSyncedAt, now);
  await writeMeta(db, META.snapshotDate, localDate);
}

async function writePeople(db: SQLiteDatabase, workspace: WorkspaceResponse): Promise<void> {
  for (const person of workspace.people) {
    await db.runAsync(
      'INSERT INTO people (id, name, is_archived) VALUES (?, ?, ?)',
      person.id,
      person.name,
      person.isArchived ? 1 : 0,
    );
  }
}

async function writeMedications(db: SQLiteDatabase, workspace: WorkspaceResponse): Promise<void> {
  for (const medication of workspace.medications) {
    // Every detail the server's PUT replaces, so the edit sheet can send back what it
    // does not show. An older server sends no form, and the row stays unsynced for editing.
    await db.runAsync(
      `INSERT INTO medications (
         id, name, strength, unit, is_archived, total_numerator, total_denominator, package_count, coverage,
         default_capacity_numerator, default_capacity_denominator,
         form, brand, manufacturer, active_ingredients, category, tags, notes,
         caution_do_not_take_with, caution_foods_to_avoid, caution_things_to_do, caution_things_to_avoid,
         caution_warning, do_not_take_with_tags
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      medication.id,
      medication.name,
      medication.strength,
      medication.unit,
      medication.isArchived ? 1 : 0,
      medication.total.numerator,
      medication.total.denominator,
      medication.packageCount,
      medication.coverage ?? null,
      medication.defaultPackageCapacity?.numerator ?? null,
      medication.defaultPackageCapacity?.denominator ?? null,
      medication.form ?? null,
      medication.brand ?? null,
      medication.manufacturer ?? null,
      JSON.stringify(medication.activeIngredients ?? []),
      medication.category ?? null,
      JSON.stringify(medication.tags ?? []),
      medication.notes ?? null,
      medication.cautions?.doNotTakeWith ?? null,
      medication.cautions?.foodsToAvoid ?? null,
      medication.cautions?.thingsToDo ?? null,
      medication.cautions?.thingsToAvoid ?? null,
      medication.cautions?.warning ?? null,
      JSON.stringify(medication.doNotTakeWithTags ?? []),
    );

    for (const entry of medication.packages) {
      const view = entry.view;
      await db.runAsync(
        `INSERT INTO packages (
           id, medication_id, ordinal, state, remaining_numerator, remaining_denominator,
           capacity_numerator, capacity_denominator, holder_person_id, is_pinned,
           label, expires_on, coverage,
           owner_person_id, active_loan_id, acquired_on, lot_number, barcode, source, storage_location, note
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        view.id,
        medication.id,
        view.ordinal,
        view.state,
        view.remaining.numerator,
        view.remaining.denominator,
        view.nominalCapacity.numerator,
        view.nominalCapacity.denominator,
        view.holderPersonId,
        view.isPinned ? 1 : 0,
        view.label ?? null,
        view.expiresOn ?? null,
        view.coverage ?? null,
        view.ownerPersonId,
        entry.activeLoanId,
        view.acquiredOn ?? null,
        view.lotNumber ?? null,
        view.barcode ?? null,
        view.source ?? null,
        view.storageLocation ?? null,
        view.note ?? null,
      );
    }
  }
}

async function writePlans(db: SQLiteDatabase, workspace: WorkspaceResponse): Promise<void> {
  for (const plan of workspace.plans) {
    await db.runAsync(
      `INSERT INTO plans (
         id, version_id, version_number, person_id, medication_id, dose_numerator, dose_denominator,
         kind, pattern, weekday_mask, interval_days, day_of_month, interval_months,
         effective_from, effective_to, local_time, time_zone_id, day_period, meal_relation, is_paused,
         minimum_interval_minutes, instructions, details_cached
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      plan.id,
      plan.versionId,
      plan.versionNumber ?? 1,
      plan.personId,
      plan.medicationDefinitionId,
      plan.dose.numerator,
      plan.dose.denominator,
      plan.kind,
      plan.pattern,
      plan.weekdayMask,
      plan.intervalDays,
      plan.dayOfMonth ?? null,
      plan.intervalMonths ?? null,
      plan.effectiveFrom,
      plan.effectiveTo,
      plan.localTime,
      plan.timeZoneId,
      plan.dayPeriod,
      plan.mealRelation ?? null,
      plan.isPaused ? 1 : 0,
      plan.minimumIntervalMinutes ?? null,
      plan.instructions ?? null,
      // Both may truly be null, so whether the server sent them at all is what says the
      // edit sheet may send them back. An older server omits them.
      'minimumIntervalMinutes' in plan && 'instructions' in plan ? 1 : 0,
    );

    // The history behind the latest version, for the governing-version rule. An older
    // server sends none, and the latest version then stands alone, as before.
    for (const version of plan.versions ?? []) {
      await db.runAsync(
        `INSERT INTO plan_versions (
           version_id, plan_id, version_number, dose_numerator, dose_denominator, kind, pattern,
           weekday_mask, interval_days, day_of_month, interval_months, effective_from, effective_to,
           local_time, time_zone_id, is_paused
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.versionId,
        plan.id,
        version.versionNumber,
        version.dose.numerator,
        version.dose.denominator,
        version.kind,
        version.pattern,
        version.weekdayMask,
        version.intervalDays,
        version.dayOfMonth ?? null,
        version.intervalMonths ?? null,
        version.effectiveFrom,
        version.effectiveTo,
        version.localTime,
        version.timeZoneId,
        version.isPaused ? 1 : 0,
      );
    }
  }
}

async function writeDue(db: SQLiteDatabase, today: TodayResponse, localDate: string): Promise<void> {
  for (const dose of today.due) {
    await db.runAsync(
      `INSERT INTO due_doses (
         plan_version_id, scheduled_for, local_date, plan_id, person_id, medication_id,
         dose_numerator, dose_denominator, kind, local_time, day_period, meal_relation,
         has_enough_stock, recorded_outcome, recorded_administration_id, conflicts
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      dose.planVersionId,
      dose.scheduledFor,
      localDate,
      dose.planId,
      dose.personId,
      dose.medicationDefinitionId,
      dose.dose.numerator,
      dose.dose.denominator,
      dose.kind,
      dose.localTime,
      dose.dayPeriod,
      dose.mealRelation,
      dose.hasEnoughStock ? 1 : 0,
      dose.recordedOutcome,
      dose.recordedAdministrationId,
      JSON.stringify(dose.conflicts ?? []),
    );
  }
}

/**
 * The server's three activity streams, one table, each row prefixed by its stream so an
 * id can never collide across them and a correction can still find its dose.
 */
async function writeActivity(db: SQLiteDatabase, activity: ActivityResponse): Promise<void> {
  const insert = `INSERT INTO activity_entries (
     id, kind, occurred_at, recorded_at, person_id, medication_id, detail, stock_source,
     package_label, from_package_label, to_package_label, quantity_numerator,
     quantity_denominator, scheduled_for, lateness_minutes, reason, administration_event_id
   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  for (const entry of activity.inventory) {
    await db.runAsync(
      insert,
      `inventory:${entry.id}`, 'inventory', entry.occurredAt, entry.recordedAt, null,
      entry.medicationDefinitionId, entry.entryType, null, entry.packageLabel, null, null,
      entry.quantity.numerator, entry.quantity.denominator, null, null, entry.reason, null,
    );
  }

  for (const event of activity.administrations) {
    await db.runAsync(
      insert,
      `administration:${event.id}`, 'administration', event.occurredAt, event.recordedAt,
      event.personId, event.medicationDefinitionId, event.outcome, event.stockSource, null, null,
      null, event.actualQuantity?.numerator ?? null, event.actualQuantity?.denominator ?? null,
      event.scheduledFor, event.latenessMinutes, null, null,
    );

    // Where the dose was drawn from, active allocations only. An older server sends none,
    // and then no dose offers a correction.
    for (const allocation of event.allocations ?? []) {
      await db.runAsync(
        `INSERT INTO activity_allocations (
           id, administration_event_id, package_id, package_label, quantity_numerator, quantity_denominator
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        allocation.id,
        event.id,
        allocation.packageId,
        allocation.packageLabel,
        allocation.quantity.numerator,
        allocation.quantity.denominator,
      );
    }
  }

  for (const correction of activity.allocationCorrections) {
    await db.runAsync(
      insert,
      `correction:${correction.id}`, 'correction', correction.recordedAt, correction.recordedAt,
      null, null, null, null, null, correction.fromPackageLabel, correction.toPackageLabel,
      correction.quantity.numerator, correction.quantity.denominator, null, null,
      correction.reason, correction.administrationEventId,
    );
  }
}

/**
 * The past counts as last synced, newest first; null before the first sync that brought
 * them, or when the cache cannot be read (the next sync writes it again).
 */
export async function readCountSessions(db: SQLiteDatabase): Promise<CountSession[] | null> {
  const value = await readMeta(db, META.countSessions);
  if (value === null) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as { sessions?: unknown };
    return Array.isArray(parsed.sessions) ? (parsed.sessions as CountSession[]) : null;
  } catch {
    return null;
  }
}

/** Every person's and medicine's name by id, archived ones included: a report may name them. */
export async function readNames(db: SQLiteDatabase): Promise<{ people: Map<string, string>; medications: Map<string, string> }> {
  const people = await db.getAllAsync<{ id: string; name: string }>('SELECT id, name FROM people');
  const medications = await db.getAllAsync<{ id: string; name: string }>('SELECT id, name FROM medications');

  return {
    people: new Map(people.map((row) => [row.id, row.name])),
    medications: new Map(medications.map((row) => [row.id, row.name])),
  };
}

export type PersonRow = {
  id: string;
  name: string;
  isArchived: boolean;
  planCount: number;
  pausedCount: number;
};

/** Everyone the household looks after, with their plan counts, names in order. */
export async function readPeople(db: SQLiteDatabase): Promise<PersonRow[]> {
  const rows = await db.getAllAsync<{
    id: string;
    name: string;
    isArchived: number;
    planCount: number;
    pausedCount: number;
  }>(
    `SELECT p.id, p.name, p.is_archived AS isArchived,
            count(pl.id) AS planCount,
            coalesce(sum(pl.is_paused), 0) AS pausedCount
       FROM people p
       LEFT JOIN plans pl ON pl.person_id = p.id
      GROUP BY p.id, p.name, p.is_archived
      ORDER BY p.is_archived, p.name`,
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    isArchived: row.isArchived === 1,
    planCount: row.planCount,
    pausedCount: row.pausedCount,
  }));
}

export type HistoryInventory = {
  id: string;
  medicationName: string;
  entryType: string;
  packageLabel: number | null;
  quantity: Quantity;
  reason: string | null;
  recordedAt: string;
};

/** One box or the loose stock a recorded dose was drawn from, as the server last listed it. */
export type HistoryAllocation = {
  /** The server's allocation id, or `pending:<id>` for one a queued correction replaced. */
  id: string;
  packageId: string | null;
  packageLabel: number | null;
  quantity: Quantity;
  /**
   * False when the box it came from is no longer sealed or opened here (disposed, lost or
   * archived, or not cached at all). The server refuses to correct such an allocation
   * (`source_retired`): retiring the box wrote off what it held, and crediting the dose
   * back to it would count stock that is gone. The loose stock is always in use.
   */
  sourceInUse: boolean;
};

export type HistoryAdministration = {
  id: string;
  /** The server's id for the dose, without the cache's `administration:` prefix. */
  administrationId: string;
  personId: string | null;
  medicationId: string | null;
  personName: string;
  medicationName: string;
  outcome: string;
  stockSource: string;
  quantity: Quantity | null;
  latenessMinutes: number | null;
  occurredAt: string;
  allocations: HistoryAllocation[];
  /** True while a stock-source correction of this dose is queued and not yet sent. */
  correctionPending: boolean;
};

export type HistoryCorrection = {
  id: string;
  /** Found through the corrected dose when the server's page still holds it. */
  medicationName: string | null;
  fromPackageLabel: number | null;
  toPackageLabel: number | null;
  quantity: Quantity;
  reason: string | null;
  recordedAt: string;
};

/** A dose this device recorded and the server has not acknowledged yet. */
export type HistoryPending = {
  id: string;
  personName: string;
  medicationName: string;
  outcome: string;
  quantity: Quantity | null;
  occurredAt: string;
};

export type History = {
  pending: HistoryPending[];
  /** Commands queued on this device and not yet acknowledged, oldest first. */
  commands: CommandRow[];
  corrections: HistoryCorrection[];
  administrations: HistoryAdministration[];
  inventory: HistoryInventory[];
};

/** The History screen: the cached server page, newest first, plus this device's queued doses. */
export async function readHistory(db: SQLiteDatabase): Promise<History> {
  const quantity = (numerator: number | null, denominator: number | null): Quantity | null =>
    numerator === null || denominator === null ? null : { numerator, denominator };

  const inventory = await db.getAllAsync<{
    id: string; medicationName: string | null; entryType: string; packageLabel: number | null;
    numerator: number; denominator: number; reason: string | null; recordedAt: string;
  }>(
    `SELECT a.id, m.name AS medicationName, a.detail AS entryType, a.package_label AS packageLabel,
            a.quantity_numerator AS numerator, a.quantity_denominator AS denominator,
            a.reason, a.recorded_at AS recordedAt
       FROM activity_entries a
       LEFT JOIN medications m ON m.id = a.medication_id
      WHERE a.kind = 'inventory'
      ORDER BY a.recorded_at DESC`,
  );

  const administrations = await db.getAllAsync<{
    id: string; personId: string | null; medicationId: string | null;
    personName: string | null; medicationName: string | null; outcome: string;
    stockSource: string | null; numerator: number | null; denominator: number | null;
    latenessMinutes: number | null; occurredAt: string;
  }>(
    `SELECT a.id, a.person_id AS personId, a.medication_id AS medicationId,
            p.name AS personName, m.name AS medicationName, a.detail AS outcome,
            a.stock_source AS stockSource,
            a.quantity_numerator AS numerator, a.quantity_denominator AS denominator,
            a.lateness_minutes AS latenessMinutes, a.occurred_at AS occurredAt
       FROM activity_entries a
       LEFT JOIN people p      ON p.id = a.person_id
       LEFT JOIN medications m ON m.id = a.medication_id
      WHERE a.kind = 'administration'
      ORDER BY a.recorded_at DESC`,
  );

  const corrections = await db.getAllAsync<{
    id: string; medicationName: string | null; fromPackageLabel: number | null;
    toPackageLabel: number | null; numerator: number; denominator: number;
    reason: string | null; recordedAt: string;
  }>(
    `SELECT c.id, m.name AS medicationName,
            c.from_package_label AS fromPackageLabel, c.to_package_label AS toPackageLabel,
            c.quantity_numerator AS numerator, c.quantity_denominator AS denominator,
            c.reason, c.recorded_at AS recordedAt
       FROM activity_entries c
       LEFT JOIN activity_entries e ON e.id = 'administration:' || c.administration_event_id
       LEFT JOIN medications m      ON m.id = e.medication_id
      WHERE c.kind = 'correction'
      ORDER BY c.recorded_at DESC`,
  );

  const allocationRows = await db.getAllAsync<{
    id: string; administrationEventId: string; packageId: string | null; packageLabel: number | null;
    numerator: number; denominator: number; sourceInUse: number;
  }>(
    `SELECT a.id, a.administration_event_id AS administrationEventId, a.package_id AS packageId,
            a.package_label AS packageLabel, a.quantity_numerator AS numerator, a.quantity_denominator AS denominator,
            CASE WHEN a.package_id IS NULL OR p.state IN ('Sealed', 'Opened') THEN 1 ELSE 0 END AS sourceInUse
       FROM activity_allocations a
       LEFT JOIN packages p ON p.id = a.package_id
      ORDER BY a.package_label IS NULL, a.package_label, a.id`,
  );
  const allocationsOf = new Map<string, HistoryAllocation[]>();
  for (const row of allocationRows) {
    const list = allocationsOf.get(row.administrationEventId) ?? [];
    list.push({
      id: row.id,
      packageId: row.packageId,
      packageLabel: row.packageLabel,
      quantity: { numerator: row.numerator, denominator: row.denominator },
      sourceInUse: row.sourceInUse === 1,
    });
    allocationsOf.set(row.administrationEventId, list);
  }

  const commands = await listCommands(db, 'queued');
  const correcting = new Set(
    commands
      .filter((command) => command.kind === 'allocation.correct')
      .map((command) => administrationIdOf(command.payload))
      .filter((id): id is string => id !== null),
  );

  // Queued, not yet acknowledged: the outbox still holds the command. A local dose the
  // server refused is shown on the Today screen as a rejection, not here.
  const pending = await db.getAllAsync<{
    id: string; personName: string | null; medicationName: string | null; outcome: string;
    numerator: number | null; denominator: number | null; occurredAt: string;
  }>(
    `SELECT l.id, p.name AS personName, m.name AS medicationName, l.outcome,
            l.quantity_numerator AS numerator, l.quantity_denominator AS denominator,
            l.occurred_at AS occurredAt
       FROM local_doses l
       JOIN outbox o ON o.local_dose_id = l.id
       LEFT JOIN people p      ON p.id = l.person_id
       LEFT JOIN medications m ON m.id = l.medication_id
      WHERE l.server_administration_id IS NULL
      ORDER BY l.occurred_at DESC`,
  );

  return {
    pending: pending.map((row) => ({
      id: row.id,
      personName: row.personName ?? '—',
      medicationName: row.medicationName ?? '—',
      outcome: row.outcome,
      quantity: quantity(row.numerator, row.denominator),
      occurredAt: row.occurredAt,
    })),
    commands,
    corrections: corrections.map((row) => ({
      id: row.id,
      medicationName: row.medicationName,
      fromPackageLabel: row.fromPackageLabel,
      toPackageLabel: row.toPackageLabel,
      quantity: { numerator: row.numerator, denominator: row.denominator },
      reason: row.reason,
      recordedAt: row.recordedAt,
    })),
    administrations: administrations.map((row) => {
      const administrationId = row.id.replace(/^administration:/, '');
      return {
        id: row.id,
        administrationId,
        personId: row.personId,
        medicationId: row.medicationId,
        personName: row.personName ?? '—',
        medicationName: row.medicationName ?? '—',
        outcome: row.outcome,
        stockSource: row.stockSource ?? '',
        quantity: quantity(row.numerator, row.denominator),
        latenessMinutes: row.latenessMinutes,
        occurredAt: row.occurredAt,
        allocations: allocationsOf.get(administrationId) ?? [],
        correctionPending: correcting.has(administrationId),
      };
    }),
    inventory: inventory.map((row) => ({
      id: row.id,
      medicationName: row.medicationName ?? '—',
      entryType: row.entryType,
      packageLabel: row.packageLabel,
      quantity: { numerator: row.numerator, denominator: row.denominator },
      reason: row.reason,
      recordedAt: row.recordedAt,
    })),
  };
}

/** The dose a queued stock-source correction is for, read from its payload. */
function administrationIdOf(payload: string): string | null {
  try {
    const body = JSON.parse(payload) as { administrationId?: unknown };
    return typeof body.administrationId === 'string' ? body.administrationId : null;
  } catch {
    return null;
  }
}

/**
 * The Today list, with local records overlaid on the cached server view.
 *
 * Where the two disagree about the same slot the row is marked conflicted rather than
 * one silently winning. A dose someone took is not a value to be clobbered by whichever
 * write arrived last.
 */
export async function readToday(db: SQLiteDatabase, localDate: string): Promise<LocalDueDose[]> {
  const rows = await db.getAllAsync<{
    planVersionId: string;
    planId: string;
    personId: string;
    personName: string | null;
    medicationId: string;
    medicationName: string | null;
    unit: string | null;
    doseNumerator: number;
    doseDenominator: number;
    kind: 'Scheduled' | 'AsNeeded';
    localTime: string | null;
    dayPeriod: string | null;
    mealRelation: string | null;
    scheduledFor: string | null;
    hasEnoughStock: number;
    conflicts: string;
    serverOutcome: string | null;
    localOutcome: string | null;
    localDoseId: string | null;
    acknowledged: string | null;
  }>(
    `SELECT d.plan_version_id AS planVersionId,
            d.plan_id         AS planId,
            d.person_id       AS personId,
            p.name            AS personName,
            d.medication_id   AS medicationId,
            m.name            AS medicationName,
            m.unit            AS unit,
            d.dose_numerator  AS doseNumerator,
            d.dose_denominator AS doseDenominator,
            d.kind            AS kind,
            d.local_time      AS localTime,
            d.day_period      AS dayPeriod,
            d.meal_relation   AS mealRelation,
            d.scheduled_for   AS scheduledFor,
            d.has_enough_stock AS hasEnoughStock,
            d.conflicts       AS conflicts,
            d.recorded_outcome AS serverOutcome,
            l.outcome         AS localOutcome,
            l.id              AS localDoseId,
            l.server_administration_id AS acknowledged
       FROM due_doses d
       LEFT JOIN people p      ON p.id = d.person_id
       LEFT JOIN medications m ON m.id = d.medication_id
       LEFT JOIN local_doses l ON l.plan_version_id = d.plan_version_id
                              AND (l.scheduled_for IS d.scheduled_for)
      WHERE d.local_date = ?
      ORDER BY coalesce(d.local_time, '99:99'), m.name`,
    localDate,
  );

  const queued = new Set(
    (await db.getAllAsync<{ localDoseId: string }>('SELECT local_dose_id AS localDoseId FROM outbox'))
      .map((row) => row.localDoseId),
  );

  return rows.map((row) => ({
    planVersionId: row.planVersionId,
    planId: row.planId,
    personId: row.personId,
    personName: row.personName ?? '—',
    medicationId: row.medicationId,
    medicationName: row.medicationName ?? '—',
    unit: row.unit ?? '',
    dose: { numerator: row.doseNumerator, denominator: row.doseDenominator },
    kind: row.kind,
    localTime: row.localTime,
    dayPeriod: row.dayPeriod,
    mealRelation: row.mealRelation,
    scheduledFor: row.scheduledFor,
    hasEnoughStock: row.hasEnoughStock === 1,
    conflicts: parseConflicts(row.conflicts),
    serverOutcome: row.serverOutcome,
    localOutcome: row.localOutcome,
    localDoseId: row.localDoseId,
    // Both sides recorded the slot and they do not agree. Surfaced, never resolved.
    isConflicted:
      row.serverOutcome !== null &&
      row.localOutcome !== null &&
      row.acknowledged === null &&
      row.serverOutcome !== row.localOutcome,
    isPending: row.localDoseId !== null && queued.has(row.localDoseId),
  }));
}

/** A warning the phone cannot read is dropped, never turned into a crash on the Today screen. */
function parseConflicts(value: string | null): DoseConflict[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? (parsed as DoseConflict[]) : [];
  } catch {
    return [];
  }
}

export async function readStock(db: SQLiteDatabase): Promise<MedicationStock[]> {
  const rows = await db.getAllAsync<{
    id: string;
    name: string;
    strength: string | null;
    unit: string;
    totalNumerator: number;
    totalDenominator: number;
    packageCount: number;
  }>(
    `SELECT id, name, strength, unit,
            total_numerator AS totalNumerator,
            total_denominator AS totalDenominator,
            package_count AS packageCount
       FROM medications
      WHERE is_archived = 0
      ORDER BY name`,
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    strength: row.strength,
    unit: row.unit,
    total: { numerator: row.totalNumerator, denominator: row.totalDenominator },
    packageCount: row.packageCount,
  }));
}

export type StockPackage = {
  id: string;
  ordinal: number;
  label: string | null;
  state: string;
  remaining: Quantity;
  capacity: Quantity;
  expiresOn: string | null;
  holderName: string | null;
  isPinned: boolean;
  coverage: string | null;
  ownerPersonId: string | null;
  ownerName: string | null;
  /** The server's loan id, `'pending'` while a loan queued here awaits its id, null when home. */
  activeLoanId: string | null;
  acquiredOn: string | null;
  lotNumber: string | null;
  barcode: string | null;
  source: string | null;
  storageLocation: string | null;
  note: string | null;
};

export type StockRow = MedicationStock & {
  coverage: string | null;
  /** The plans not already paused, which archiving the medicine would pause. */
  standingPlanCount: number;
  /** The catalogue's usual box size, offered when stock is added; null when never set. */
  defaultCapacity: Quantity | null;
  /** What is not inside any sealed or opened box: the total less those boxes. */
  loose: Quantity;
  packages: StockPackage[];
};

/**
 * The Stock screen's rows: every unarchived medication with its boxes, retired ones
 * last, and the loose amount worked out from the cached total exactly, never in floating
 * point.
 */
export async function readStockWithPackages(db: SQLiteDatabase): Promise<StockRow[]> {
  const medications = await db.getAllAsync<{
    id: string;
    name: string;
    strength: string | null;
    unit: string;
    totalNumerator: number;
    totalDenominator: number;
    packageCount: number;
    coverage: string | null;
    defaultCapacityNumerator: number | null;
    defaultCapacityDenominator: number | null;
    standingPlanCount: number;
  }>(
    `SELECT m.id, m.name, m.strength, m.unit,
            m.total_numerator AS totalNumerator,
            m.total_denominator AS totalDenominator,
            m.package_count AS packageCount,
            m.coverage,
            m.default_capacity_numerator AS defaultCapacityNumerator,
            m.default_capacity_denominator AS defaultCapacityDenominator,
            (SELECT count(*) FROM plans pl WHERE pl.medication_id = m.id AND pl.is_paused = 0) AS standingPlanCount
       FROM medications m
      WHERE m.is_archived = 0
      ORDER BY m.name`,
  );

  const packages = await db.getAllAsync<{
    id: string;
    medicationId: string;
    ordinal: number;
    label: string | null;
    state: string;
    remainingNumerator: number;
    remainingDenominator: number;
    capacityNumerator: number;
    capacityDenominator: number;
    expiresOn: string | null;
    holderName: string | null;
    isPinned: number;
    coverage: string | null;
    ownerPersonId: string | null;
    ownerName: string | null;
    activeLoanId: string | null;
    acquiredOn: string | null;
    lotNumber: string | null;
    barcode: string | null;
    source: string | null;
    storageLocation: string | null;
    note: string | null;
  }>(
    `SELECT pk.id, pk.medication_id AS medicationId, pk.ordinal, pk.label, pk.state,
            pk.remaining_numerator AS remainingNumerator,
            pk.remaining_denominator AS remainingDenominator,
            pk.capacity_numerator AS capacityNumerator,
            pk.capacity_denominator AS capacityDenominator,
            pk.expires_on AS expiresOn,
            p.name AS holderName,
            pk.is_pinned AS isPinned,
            pk.coverage,
            pk.owner_person_id AS ownerPersonId,
            o.name AS ownerName,
            pk.active_loan_id AS activeLoanId,
            pk.acquired_on AS acquiredOn,
            pk.lot_number AS lotNumber,
            pk.barcode,
            pk.source,
            pk.storage_location AS storageLocation,
            pk.note
       FROM packages pk
       LEFT JOIN people p ON p.id = pk.holder_person_id
       LEFT JOIN people o ON o.id = pk.owner_person_id
      ORDER BY CASE pk.state WHEN 'Opened' THEN 0 WHEN 'Sealed' THEN 1 ELSE 2 END, pk.ordinal`,
  );

  return medications.map((medication) => {
    const boxes: StockPackage[] = packages
      .filter((row) => row.medicationId === medication.id)
      .map((row) => ({
        id: row.id,
        ordinal: row.ordinal,
        label: row.label,
        state: row.state,
        remaining: { numerator: row.remainingNumerator, denominator: row.remainingDenominator },
        capacity: { numerator: row.capacityNumerator, denominator: row.capacityDenominator },
        expiresOn: row.expiresOn,
        holderName: row.holderName,
        isPinned: row.isPinned === 1,
        coverage: row.coverage,
        ownerPersonId: row.ownerPersonId,
        ownerName: row.ownerName,
        activeLoanId: row.activeLoanId,
        acquiredOn: row.acquiredOn,
        lotNumber: row.lotNumber,
        barcode: row.barcode,
        source: row.source,
        storageLocation: row.storageLocation,
        note: row.note,
      }));

    const total = { numerator: medication.totalNumerator, denominator: medication.totalDenominator };
    const boxed = addQuantities(
      boxes.filter((box) => box.state === 'Sealed' || box.state === 'Opened').map((box) => box.remaining),
    );
    const loose = subtractQuantity(total, boxed);

    return {
      id: medication.id,
      name: medication.name,
      strength: medication.strength,
      unit: medication.unit,
      total,
      packageCount: medication.packageCount,
      coverage: medication.coverage,
      standingPlanCount: medication.standingPlanCount,
      defaultCapacity:
        medication.defaultCapacityNumerator !== null && medication.defaultCapacityDenominator !== null
          ? { numerator: medication.defaultCapacityNumerator, denominator: medication.defaultCapacityDenominator }
          : null,
      loose: compareQuantities(loose, ZERO) < 0 ? ZERO : loose,
      packages: boxes,
    };
  });
}

export type ArchivedMedication = { id: string; name: string; strength: string | null };

/** The archived medicines, for the Stock screen's group that restores them. */
export async function readArchivedMedications(db: SQLiteDatabase): Promise<ArchivedMedication[]> {
  return db.getAllAsync<ArchivedMedication>(
    'SELECT id, name, strength FROM medications WHERE is_archived = 1 ORDER BY name',
  );
}

/** A list column as cached: a JSON array of text, or empty when it cannot be read. */
function parseTextList(value: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * One medicine's whole definition as cached, for the edit sheet; null when it is not on
 * the phone. `detailsCached` is false until a sync since schema v9 has brought the
 * details, and the sheet then refuses to send anything back in their place.
 */
export async function readMedicationDetails(db: SQLiteDatabase, id: string): Promise<MedicationDetails | null> {
  const row = await db.getFirstAsync<{
    id: string;
    name: string;
    form: string | null;
    unit: string;
    strength: string | null;
    brand: string | null;
    manufacturer: string | null;
    activeIngredients: string | null;
    defaultCapacityNumerator: number | null;
    defaultCapacityDenominator: number | null;
    category: string | null;
    tags: string | null;
    notes: string | null;
    cautionDoNotTakeWith: string | null;
    cautionFoodsToAvoid: string | null;
    cautionThingsToDo: string | null;
    cautionThingsToAvoid: string | null;
    cautionWarning: string | null;
    coverage: string | null;
    doNotTakeWithTags: string | null;
  }>(
    `SELECT id, name, form, unit, strength, brand, manufacturer,
            active_ingredients AS activeIngredients,
            default_capacity_numerator AS defaultCapacityNumerator,
            default_capacity_denominator AS defaultCapacityDenominator,
            category, tags, notes,
            caution_do_not_take_with AS cautionDoNotTakeWith,
            caution_foods_to_avoid AS cautionFoodsToAvoid,
            caution_things_to_do AS cautionThingsToDo,
            caution_things_to_avoid AS cautionThingsToAvoid,
            caution_warning AS cautionWarning,
            coverage,
            do_not_take_with_tags AS doNotTakeWithTags
       FROM medications WHERE id = ?`,
    id,
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    form: row.form,
    unit: row.unit,
    strength: row.strength,
    brand: row.brand,
    manufacturer: row.manufacturer,
    activeIngredients: parseTextList(row.activeIngredients),
    defaultCapacity:
      row.defaultCapacityNumerator !== null && row.defaultCapacityDenominator !== null
        ? { numerator: row.defaultCapacityNumerator, denominator: row.defaultCapacityDenominator }
        : null,
    category: row.category,
    tags: parseTextList(row.tags),
    notes: row.notes,
    cautionDoNotTakeWith: row.cautionDoNotTakeWith,
    cautionFoodsToAvoid: row.cautionFoodsToAvoid,
    cautionThingsToDo: row.cautionThingsToDo,
    cautionThingsToAvoid: row.cautionThingsToAvoid,
    cautionWarning: row.cautionWarning,
    coverage: row.coverage,
    doNotTakeWithTags: parseTextList(row.doNotTakeWithTags),
    detailsCached: row.form !== null,
  };
}

export type PlanRow = PlanShape & {
  id: string;
  versionId: string;
  /** The latest version's number, for the next version a phone edit appends. */
  versionNumber: number;
  personId: string;
  medicationId: string;
  personName: string;
  medicationName: string;
  unit: string;
  dose: Quantity;
  timeZoneId: string;
  mealRelation: string | null;
  /** Archived on the server or queued so here: resuming waits until it is restored, as on the web. */
  personArchived: boolean;
  medicationArchived: boolean;
  /** Details the edit sheet does not show and sends back exactly as cached. */
  minimumIntervalMinutes: number | null;
  instructions: string | null;
  /** False on a row cached before schema v10 and not refreshed since: not editable yet. */
  detailsCached: boolean;
};

/** Every cached plan with the names the screen shows, people in alphabetical order. */
export async function readPlans(db: SQLiteDatabase): Promise<PlanRow[]> {
  const rows = await db.getAllAsync<{
    id: string;
    versionId: string;
    versionNumber: number;
    personId: string;
    medicationId: string;
    personName: string | null;
    medicationName: string | null;
    unit: string | null;
    doseNumerator: number;
    doseDenominator: number;
    kind: 'Scheduled' | 'AsNeeded';
    pattern: PlanShape['pattern'];
    weekdayMask: number | null;
    intervalDays: number | null;
    dayOfMonth: number | null;
    intervalMonths: number | null;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    localTime: string | null;
    timeZoneId: string;
    dayPeriod: string | null;
    mealRelation: string | null;
    isPaused: number;
    personArchived: number;
    medicationArchived: number;
    minimumIntervalMinutes: number | null;
    instructions: string | null;
    detailsCached: number;
  }>(
    `SELECT pl.id, pl.version_id AS versionId, pl.version_number AS versionNumber,
            pl.person_id AS personId, pl.medication_id AS medicationId,
            p.name AS personName, m.name AS medicationName, m.unit AS unit,
            pl.dose_numerator AS doseNumerator, pl.dose_denominator AS doseDenominator,
            pl.kind, pl.pattern,
            pl.weekday_mask AS weekdayMask, pl.interval_days AS intervalDays,
            pl.day_of_month AS dayOfMonth, pl.interval_months AS intervalMonths,
            pl.effective_from AS effectiveFrom, pl.effective_to AS effectiveTo,
            pl.local_time AS localTime, pl.time_zone_id AS timeZoneId,
            pl.day_period AS dayPeriod, pl.meal_relation AS mealRelation,
            pl.is_paused AS isPaused,
            pl.minimum_interval_minutes AS minimumIntervalMinutes, pl.instructions,
            pl.details_cached AS detailsCached,
            coalesce(p.is_archived, 0) AS personArchived,
            coalesce(m.is_archived, 0) AS medicationArchived
       FROM plans pl
       LEFT JOIN people p      ON p.id = pl.person_id
       LEFT JOIN medications m ON m.id = pl.medication_id
      ORDER BY p.name, m.name, coalesce(pl.local_time, '99:99')`,
  );

  return rows.map((row) => ({
    id: row.id,
    versionId: row.versionId,
    versionNumber: row.versionNumber,
    personId: row.personId,
    medicationId: row.medicationId,
    personName: row.personName ?? '—',
    medicationName: row.medicationName ?? '—',
    unit: row.unit ?? '',
    dose: { numerator: row.doseNumerator, denominator: row.doseDenominator },
    kind: row.kind,
    pattern: row.pattern,
    weekdayMask: row.weekdayMask,
    intervalDays: row.intervalDays,
    dayOfMonth: row.dayOfMonth,
    intervalMonths: row.intervalMonths,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    localTime: row.localTime,
    timeZoneId: row.timeZoneId,
    dayPeriod: row.dayPeriod,
    mealRelation: row.mealRelation,
    isPaused: row.isPaused === 1,
    personArchived: row.personArchived === 1,
    medicationArchived: row.medicationArchived === 1,
    minimumIntervalMinutes: row.minimumIntervalMinutes,
    instructions: row.instructions,
    detailsCached: row.detailsCached === 1,
  }));
}

/** Where a recorded dose's amount may be moved to: the boxes it may draw from, and the loose stock. */
export type CorrectionTargets = {
  /** Named by ordinal only, as the web's correction dialog names them. */
  boxes: { id: string; ordinal: number; remaining: Quantity }[];
  loose: Quantity;
};

/**
 * The sources a stock-source correction may name for a dose of this medicine taken by
 * this person: sealed or opened boxes that are not in someone else's hands (the server's
 * eligibility rule, `PackageConsumptionPolicy.IsEligible`), and the loose stock, worked
 * out exactly as the Stock screen does — the total less every sealed or opened box.
 */
export async function readCorrectionTargets(
  db: SQLiteDatabase,
  medicationId: string,
  personId: string | null,
): Promise<CorrectionTargets> {
  const rows = await db.getAllAsync<{
    id: string;
    ordinal: number;
    state: string;
    holderPersonId: string | null;
    remainingNumerator: number;
    remainingDenominator: number;
  }>(
    `SELECT id, ordinal, state, holder_person_id AS holderPersonId,
            remaining_numerator AS remainingNumerator, remaining_denominator AS remainingDenominator
       FROM packages
      WHERE medication_id = ? AND state IN ('Sealed', 'Opened')
      ORDER BY ordinal`,
    medicationId,
  );
  const medication = await db.getFirstAsync<{ totalNumerator: number; totalDenominator: number }>(
    'SELECT total_numerator AS totalNumerator, total_denominator AS totalDenominator FROM medications WHERE id = ?',
    medicationId,
  );

  const remaining = (row: (typeof rows)[number]): Quantity => ({
    numerator: row.remainingNumerator,
    denominator: row.remainingDenominator,
  });
  const total = medication ? { numerator: medication.totalNumerator, denominator: medication.totalDenominator } : ZERO;
  const loose = subtractQuantity(total, addQuantities(rows.map(remaining)));

  return {
    boxes: rows
      .filter((row) => row.holderPersonId === null || row.holderPersonId === personId)
      .map((row) => ({ id: row.id, ordinal: row.ordinal, remaining: remaining(row) })),
    loose: compareQuantities(loose, ZERO) < 0 ? ZERO : loose,
  };
}

/** Packages a dose may be drawn from, for the advanced source picker. */
export async function readPackageOptions(
  db: SQLiteDatabase,
  medicationId: string,
): Promise<PackageOption[]> {
  const rows = await db.getAllAsync<{
    id: string;
    medicationId: string;
    ordinal: number;
    state: string;
    remainingNumerator: number;
    remainingDenominator: number;
    capacityNumerator: number;
    capacityDenominator: number;
    isPinned: number;
  }>(
    `SELECT id, medication_id AS medicationId, ordinal, state,
            remaining_numerator AS remainingNumerator,
            remaining_denominator AS remainingDenominator,
            capacity_numerator AS capacityNumerator,
            capacity_denominator AS capacityDenominator,
            is_pinned AS isPinned
       FROM packages
      WHERE medication_id = ? AND state IN ('Sealed', 'Opened')
      ORDER BY ordinal`,
    medicationId,
  );

  return rows.map((row) => ({
    id: row.id,
    medicationId: row.medicationId,
    ordinal: row.ordinal,
    state: row.state,
    remaining: { numerator: row.remainingNumerator, denominator: row.remainingDenominator },
    capacity: { numerator: row.capacityNumerator, denominator: row.capacityDenominator },
    isPinned: row.isPinned === 1,
  }));
}

/** One version of a plan as the reminder query reads it, before the governing rule. */
type ReminderVersionRow = {
  planId: string;
  planVersionId: string;
  versionNumber: number;
  medicationName: string | null;
  personName: string | null;
  doseNumerator: number;
  doseDenominator: number;
  kind: 'Scheduled' | 'AsNeeded';
  pattern: RecurrencePattern;
  weekdayMask: number | null;
  intervalDays: number | null;
  dayOfMonth: number | null;
  intervalMonths: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  localTime: string | null;
  timeZoneId: string;
  isPaused: number;
};

// An archived person's plans were kept out of the server's Today list in the same slice
// that made archiving pause them. The phone filtered the medication but not the person,
// so a household member who had been archived could still be reminded by name from a
// snapshot taken before that cascade existed.
const REMINDER_VERSION_COLUMNS = `
            m.name AS medicationName,
            p.name AS personName,
            v.dose_numerator AS doseNumerator,
            v.dose_denominator AS doseDenominator,
            v.kind, v.pattern,
            v.weekday_mask AS weekdayMask,
            v.interval_days AS intervalDays,
            v.day_of_month AS dayOfMonth,
            v.interval_months AS intervalMonths,
            v.effective_from AS effectiveFrom,
            v.effective_to AS effectiveTo,
            v.local_time AS localTime,
            v.time_zone_id AS timeZoneId,
            v.is_paused AS isPaused`;

const REMINDER_VERSION_FILTER = `
      WHERE (m.is_archived = 0 OR m.is_archived IS NULL)
        AND (p.is_archived = 0 OR p.is_archived IS NULL)`;

/**
 * Every plan version that may govern a day ahead, with the names the reminder shows.
 *
 * The latest version comes from `plans`, where a decision queued on the phone (a pause,
 * an end, a restart, a plan created here) is already applied; the earlier ones from
 * `plan_versions`. The server's governing-version rule then bounds each by the next
 * one's start, so an edit dated in the future leaves the earlier version reminding until
 * the new one begins, and never both at once.
 */
export async function readReminderPlans(db: SQLiteDatabase): Promise<ReminderPlan[]> {
  const latest = await db.getAllAsync<ReminderVersionRow>(
    `SELECT v.id AS planId, v.version_id AS planVersionId, v.version_number AS versionNumber,${REMINDER_VERSION_COLUMNS}
       FROM plans v
       LEFT JOIN medications m ON m.id = v.medication_id
       LEFT JOIN people p      ON p.id = v.person_id${REMINDER_VERSION_FILTER}`,
  );
  const earlier = await db.getAllAsync<ReminderVersionRow>(
    `SELECT v.plan_id AS planId, v.version_id AS planVersionId, v.version_number AS versionNumber,${REMINDER_VERSION_COLUMNS}
       FROM plan_versions v
       JOIN plans pl           ON pl.id = v.plan_id
       LEFT JOIN medications m ON m.id = pl.medication_id
       LEFT JOIN people p      ON p.id = pl.person_id${REMINDER_VERSION_FILTER}
        AND v.version_id <> pl.version_id
        AND v.version_number < pl.version_number`,
  );

  const byPlan = new Map<string, (Omit<ReminderVersionRow, 'isPaused'> & { isPaused: boolean })[]>();
  for (const row of [...earlier, ...latest]) {
    const versions = byPlan.get(row.planId) ?? [];
    versions.push({ ...row, isPaused: row.isPaused === 1 });
    byPlan.set(row.planId, versions);
  }

  const plans: ReminderPlan[] = [];
  for (const versions of byPlan.values()) {
    for (const version of governedVersions(versions)) {
      plans.push({
        planVersionId: version.planVersionId,
        medicationName: version.medicationName ?? '—',
        personName: version.personName ?? '—',
        doseLabel: formatQuantity({ numerator: version.doseNumerator, denominator: version.doseDenominator }),
        kind: version.kind,
        pattern: version.pattern,
        weekdayMask: version.weekdayMask,
        intervalDays: version.intervalDays,
        dayOfMonth: version.dayOfMonth,
        intervalMonths: version.intervalMonths,
        effectiveFrom: version.effectiveFrom,
        effectiveTo: version.effectiveTo,
        localTime: version.localTime,
        isPaused: version.isPaused,
        timeZoneId: version.timeZoneId,
      });
    }
  }

  return plans;
}
