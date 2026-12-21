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
 * True when some reminder is armed more than once: more repeating triggers for a plan
 * version than it needs (one daily, one per weekday), or two one-offs for the same version
 * at the same instant. `repeatingSlots` says how many repeating triggers each version needs
 * now; a version missing from it needs none.
 *
 * Builds before reconciles ran one at a time could arm everything twice or three times over
 * (overlapping runs each cleared the list, then each armed every plan). The owner's Huawei
 * still held three of each after updating, on 2026-12-21; the plans had not changed, so the
 * unchanged-signature shortcut kept them, and each dose would have been announced three times.
 */
export function armedTwice(rows: readonly ArmedReminder[], repeatingSlots: ReadonlyMap<string, number>): boolean {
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

    const count = (repeating.get(row.planVersionId) ?? 0) + 1;
    if (count > (repeatingSlots.get(row.planVersionId) ?? 0)) {
      return true;
    }

    repeating.set(row.planVersionId, count);
  }

  return false;
}
