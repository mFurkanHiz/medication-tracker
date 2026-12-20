/**
 * Telling whether the reminders' OS alarms were lost to a reboot nobody re-armed them after.
 *
 * Android forgets every alarm on a reboot. expo-notifications re-arms them from its own
 * stored list when the system announces the boot (BOOT_COMPLETED), but some vendors do not
 * announce it to an app the user has not allowed to start by itself: on the owner's Huawei
 * (EMUI 12, 2026-10-12) the app was never started after a reboot and AlarmManager held
 * nothing for it, while the library's list still reported the reminders as scheduled. The
 * phone cannot see its own alarms, so it has to recognise that case instead.
 *
 * Two readings decide it, both from the `boot-signal` native module: the boot the phone is
 * running in, and the boot the system last announced to the app (its own receiver records
 * it, next to the library's). The alarms are lost only when the phone restarted since the
 * reminders were armed **and** this boot was never announced. When it was announced, the
 * library has already re-armed them, possibly with an inexact alarm that is due but not yet
 * delivered; cancelling and re-arming that would move today's reminder to tomorrow (why the
 * hourly re-arm was withdrawn from PR #71), so the app leaves them alone.
 *
 * Pure functions, no React Native: unit-tested in Node.
 */

/** One boot: its count (Settings.Global.BOOT_COUNT) and wall-clock time. Either may be unknown. */
export type Boot = { count: number | null; epochMs: number | null };

/** What the device says now. */
export type BootMark = Boot & {
  /** The boot the system last announced to the app; null parts were never recorded. */
  announced: Boot;
};

/**
 * How far two readings of the boot time may differ and still be the same boot, for vendors
 * that keep no boot count. The boot time is wall clock minus elapsed time, so it moves when
 * the clock is corrected; ten minutes covers network time corrections.
 */
export const BOOT_EPOCH_TOLERANCE_MS = 10 * 60 * 1000;

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function epoch(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The native module's raw answer, normalised. Null when it says nothing usable about now. */
export function toBootMark(
  raw:
    | { bootCount?: unknown; bootEpochMs?: unknown; announcedBootCount?: unknown; announcedBootEpochMs?: unknown }
    | null
    | undefined,
): BootMark | null {
  if (!raw) {
    return null;
  }

  const current = { count: count(raw.bootCount), epochMs: epoch(raw.bootEpochMs) };
  if (current.count === null && current.epochMs === null) {
    return null;
  }

  return { ...current, announced: { count: count(raw.announcedBootCount), epochMs: epoch(raw.announcedBootEpochMs) } };
}

/** What is stored after arming: the boot the reminders were armed in. */
export function serializeBoot(boot: Boot): string {
  return JSON.stringify({ count: boot.count, epochMs: boot.epochMs });
}

/** Reads what serializeBoot wrote. A missing or damaged value is null. */
export function parseBoot(stored: string | null): Boot | null {
  if (!stored) {
    return null;
  }

  try {
    const value = JSON.parse(stored) as { count?: unknown; epochMs?: unknown };
    const boot = { count: count(value.count), epochMs: epoch(value.epochMs) };
    return boot.count === null && boot.epochMs === null ? null : boot;
  } catch {
    return null;
  }
}

/**
 * Whether two readings are the same boot: true, false, or null when they cannot be
 * compared. Boot counts decide when both are known; otherwise boot times within the
 * tolerance.
 */
export function sameBoot(a: Boot, b: Boot): boolean | null {
  if (a.count !== null && b.count !== null) {
    return a.count === b.count;
  }

  if (a.epochMs !== null && b.epochMs !== null) {
    return Math.abs(a.epochMs - b.epochMs) <= BOOT_EPOCH_TOLERANCE_MS;
  }

  return null;
}

/**
 * True when the alarms armed in `armedIn` are gone and nobody re-armed them: the phone has
 * restarted since, and the system did not announce this boot to the app.
 *
 * Every doubt answers false, which keeps the behaviour the app had before this module:
 * - no reading now (iOS, the web, a build without the native module);
 * - nothing stored yet (first run of this build: an update keeps the alarms, and the
 *   library re-arms on MY_PACKAGE_REPLACED; a fresh install has none to lose);
 * - readings that cannot be compared.
 */
export function alarmsLostSince(armedIn: Boot | null, current: BootMark | null): boolean {
  if (current === null || armedIn === null) {
    return false;
  }

  if (sameBoot(armedIn, current) !== false) {
    return false;
  }

  return sameBoot(current.announced, current) !== true;
}
