/**
 * Telling whether the reminders' OS alarms were lost to a force stop.
 *
 * A force stop (Settings → Force stop, `am force-stop`, or a vendor's battery manager doing
 * the same) removes every AlarmManager alarm the app set, and nothing announces it. On the
 * owner's Huawei (EMUI 12, 2026-12-21) the app came back after one with AlarmManager empty,
 * while the notification library still listed three reminders and the Today screen said
 * "3 scheduled reminders"; none of them would have fired.
 *
 * The app cannot read its alarms back, so the `boot-signal` native module keeps a marker that
 * the same force stop removes (a persisted JobScheduler job that never runs, `AlarmGuard`).
 * The reconcile places it after arming, and a marker that was placed and is now gone means
 * the alarms went with it. A reboot keeps the marker; reboots are `./boot`'s concern.
 *
 * Pure, no React Native: unit-tested in Node.
 */

/** Stored in the snapshot meta once the marker has been placed next to the reminders. */
export const GUARD_ARMED = 'armed';

/**
 * True when the marker placed next to the reminders is gone, so their alarms are too.
 *
 * Every doubt answers false, which keeps the behaviour the app had before the marker:
 * - never placed (the first run of this build, or a fresh install): nothing to compare;
 * - no answer from the device (iOS, the web, a build without the native function).
 */
export function alarmsStoppedSince(armedWithGuard: boolean, guardPresent: boolean | null): boolean {
  return armedWithGuard && guardPresent === false;
}
