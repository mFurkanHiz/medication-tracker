import { requireOptionalNativeModule } from 'expo';

/** What the Android module answers. -1 means the vendor keeps no boot count. */
export type NativeBootMark = { bootCount: number; bootEpochMs: number };

type BootSignalModule = { getBootMark(): NativeBootMark };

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
