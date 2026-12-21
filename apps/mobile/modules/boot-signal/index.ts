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

type BootSignalModule = { getBootMark(): NativeBootMark | null };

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
