import { requireOptionalNativeModule } from 'expo';

/**
 * What the Android module answers. -1 marks a part the device cannot supply or that was
 * never recorded (no boot announced to the app yet).
 */
export type NativeBootMark = {
  bootCount: number;
  bootEpochMs: number;
  announcedBootCount: number;
  announcedBootEpochMs: number;
};

type BootSignalModule = {
  getBootMark(): NativeBootMark | null;
  // Absent from a build made before the alarm guard existed.
  isAlarmGuardPresent?(): boolean | null;
  armAlarmGuard?(): boolean;
};

// Android only. Elsewhere (iOS, the web, tests) the module is absent and the app behaves
// as it did before it existed.
const native = requireOptionalNativeModule<BootSignalModule>('MedicationTrackerBootSignal');

export function readNativeBootMark(): NativeBootMark | null {
  if (!native) {
    return null;
  }

  try {
    return native.getBootMark();
  } catch {
    return null;
  }
}

/**
 * Whether the marker armed next to the reminders is still there: false once the app was
 * force-stopped, which removed the reminders' alarms too. Null when it cannot be told.
 */
export function readNativeAlarmGuard(): boolean | null {
  if (!native?.isAlarmGuardPresent) {
    return null;
  }

  try {
    const present = native.isAlarmGuardPresent();
    return typeof present === 'boolean' ? present : null;
  } catch {
    return null;
  }
}

/** Places the marker; true when it is in place afterwards. */
export function armNativeAlarmGuard(): boolean {
  if (!native?.armAlarmGuard) {
    return false;
  }

  try {
    return native.armAlarmGuard() === true;
  } catch {
    return false;
  }
}
