/**
 * Which of the reminders this device armed should still be pending in the notification
 * library, and whether the library still holds all of them.
 *
 * The library deletes a one-off (`date`) request once it has fired, and on a boot it
 * drops any whose time passed while the phone was off. Those are not missing, they are
 * done; counting them as missing made the reconcile rebuild everything, and a rebuild
 * cancels live daily alarms too, including an inexact one that is due but not yet
 * delivered, which moves today's reminder to tomorrow. Pure, unit-tested in Node.
 */

export type ArmedReminder = {
  notificationId: string;
  /** The plan version it reminds for. */
  planVersionId: string;
  triggerKind: string;
  /** ISO time of a one-off trigger; null for repeating ones. */
  firesAt: string | null;
};

/** The armed reminders the library should still hold at `now`. */
export function stillExpected(rows: readonly ArmedReminder[], now: Date): ArmedReminder[] {
  return rows.filter((row) => {
    if (row.triggerKind !== 'date') {
      return true;
    }

    const at = row.firesAt === null ? Number.NaN : Date.parse(row.firesAt);
    // An unreadable time is kept: better one needless rebuild than a missed reminder.
    return Number.isNaN(at) || at > now.getTime();
  });
}

/** True when the library lists every reminder that should still be pending. */
export function libraryHoldsAll(rows: readonly ArmedReminder[], liveIds: ReadonlySet<string>, now: Date): boolean {
  return stillExpected(rows, now).every((row) => liveIds.has(row.notificationId));
}

/**
 * Notifications the library holds that this device's list does not know. Nothing but the
 * reminder reconcile schedules local notifications in this app, so each one is left over:
 * by an older build, or by a write to the list that failed after the library accepted it.
 * Left alone it fires next to the real reminder, and no rebuild would ever cancel it.
 */
export function strays(rows: readonly ArmedReminder[], liveIds: ReadonlySet<string>): string[] {
  const known = new Set(rows.map((row) => row.notificationId));
  return [...liveIds].filter((id) => !known.has(id));
}

/**
 * True when what is armed is not what the plans need now, though the plans themselves did
 * not change: a plan version holding a different number of repeating triggers than it needs
 * (one daily, one per selected weekday, none otherwise), or two one-offs for the same
 * version at the same instant. `repeatingSlots` says how many repeating triggers each
 * version needs now; a version missing from it needs none. Repeating triggers stay in the
 * library after they fire, so outside these cases the count is exact.
 *
 * Too many: builds before reconciles ran one at a time could arm everything two or three
 * times over (overlapping runs each cleared the list, then each armed every plan). The
 * owner's Huawei still held three of each after updating, on 2026-12-21; the plans had not
 * changed, so the unchanged-signature shortcut kept them, and each dose would have been
 * announced three times.
 *
 * Too few: a version armed before its start date gets a run of one-offs, and once it
 * starts it needs a repeating trigger that nothing else would add; when the run is used up
 * the plan would go silent. Also a plan whose scheduling failed, which is retried this way.
 */
export function armedWrongly(rows: readonly ArmedReminder[], repeatingSlots: ReadonlyMap<string, number>): boolean {
  const repeating = new Map<string, number>();
  const instants = new Set<string>();

  for (const row of rows) {
    if (row.triggerKind === 'date') {
      const key = `${row.planVersionId}|${row.firesAt ?? ''}`;
      if (instants.has(key)) {
        return true;
      }

      instants.add(key);
      continue;
    }

    repeating.set(row.planVersionId, (repeating.get(row.planVersionId) ?? 0) + 1);
  }

  for (const [planVersionId, count] of repeating) {
    if (count !== (repeatingSlots.get(planVersionId) ?? 0)) {
      return true;
    }
  }

  for (const [planVersionId, needed] of repeatingSlots) {
    if (needed > 0 && !repeating.has(planVersionId)) {
      return true;
    }
  }

  return false;
}
