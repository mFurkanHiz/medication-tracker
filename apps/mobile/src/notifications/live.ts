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
