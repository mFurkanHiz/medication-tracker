/**
 * Telling whether the phone has restarted since the reminders were last armed.
 *
 * Android forgets every alarm on a reboot. expo-notifications re-arms them from its own
 * stored list when the system delivers BOOT_COMPLETED, but some vendors do not deliver it
 * to an app the user has not allowed to start by itself: on the owner's Huawei (EMUI 12,
 * 2026-10-12) the app was never started after a reboot and AlarmManager held nothing for
 * it, while the library's list still reported the reminders as scheduled. The phone cannot
 * see its own alarms, so it has to recognise the reboot instead, and re-arm then.
 *
 * Re-arming only after a reboot is also what keeps it safe. Re-arming on a timer was tried
 * and withdrawn: on Android 12+ the alarms are inexact, and cancelling one that is due but
 * not yet delivered moved that day's reminder to tomorrow. After a reboot there is nothing
 * pending to cancel.
 *
 * Pure functions, no React Native: unit-tested in Node.
 */

/** What the device says about its current boot. Either part may be unknown. */
export type BootMark = {
  /** Settings.Global.BOOT_COUNT: increases by one on every boot. Null when unavailable. */
  count: number | null;
  /** Wall-clock time of the boot, in epoch milliseconds. Null when unavailable. */
  epochMs: number | null;
};

/**
 * How far two readings of the boot time may differ and still be the same boot. The boot
 * time is wall clock minus elapsed time, so it moves when the clock is corrected; ten
 * minutes covers network time corrections. A manual clock change beyond that is read as a
 * reboot, which only costs one extra re-arm.
 */
export const BOOT_EPOCH_TOLERANCE_MS = 10 * 60 * 1000;

/** The native module's raw answer, normalised. Anything unusable becomes null. */
export function toBootMark(raw: { bootCount?: unknown; bootEpochMs?: unknown } | null | undefined): BootMark | null {
  if (!raw) {
    return null;
  }

  const count = typeof raw.bootCount === 'number' && Number.isInteger(raw.bootCount) && raw.bootCount >= 0 ? raw.bootCount : null;
  const epochMs = typeof raw.bootEpochMs === 'number' && Number.isFinite(raw.bootEpochMs) && raw.bootEpochMs > 0 ? raw.bootEpochMs : null;

  return count === null && epochMs === null ? null : { count, epochMs };
}

export function serializeBootMark(mark: BootMark): string {
  return JSON.stringify({ count: mark.count, epochMs: mark.epochMs });
}

/** Reads what serializeBootMark wrote. A missing or damaged value is null. */
export function parseBootMark(stored: string | null): BootMark | null {
  if (!stored) {
    return null;
  }

  try {
    const value = JSON.parse(stored) as { count?: unknown; epochMs?: unknown };
    return toBootMark({ bootCount: value.count, bootEpochMs: value.epochMs });
  } catch {
    return null;
  }
}

/**
 * True when the device has booted since `stored` was recorded, so the alarms armed then
 * may be gone.
 *
 * - No reading now (iOS, the web, a build without the native module): false. Behaviour
 *   stays what it was before this module existed.
 * - A reading now but none stored (first run with this code, or a fresh install): true,
 *   once, so the reminders are armed under a known boot.
 * - Both boot counts known: they differ.
 * - Otherwise both boot times known: they differ by more than the tolerance.
 * - Nothing comparable: false.
 */
export function rebootedSince(stored: BootMark | null, current: BootMark | null): boolean {
  if (current === null) {
    return false;
  }

  if (stored === null) {
    return true;
  }

  if (stored.count !== null && current.count !== null) {
    return stored.count !== current.count;
  }

  if (stored.epochMs !== null && current.epochMs !== null) {
    return Math.abs(stored.epochMs - current.epochMs) > BOOT_EPOCH_TOLERANCE_MS;
  }

  return false;
}
