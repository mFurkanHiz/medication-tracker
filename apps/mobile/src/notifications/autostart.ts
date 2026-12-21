/**
 * Phones whose maker keeps an app from starting by itself until the user allows it.
 *
 * On these Android skins an app the user has not put on the maker's auto-launch list gets
 * no BOOT_COMPLETED after a restart, so the reminders' alarms stay gone until the app is
 * opened. The owner's Huawei (EMUI 12) showed it on 2026-10-12 and again on 2026-12-21:
 * with auto-launch off nothing came back until the app was opened; with it on, the alarms
 * were back about four minutes after unlocking, without opening the app. Opening the app
 * re-arms everything in any case (reminders.ts), so this is about the hours between a
 * restart and the next time the app is opened, and the user is the only one who can
 * change it. The screen therefore says so, on these makers only.
 *
 * Pure, so the matching is tested without a device: the caller passes what React Native's
 * `Platform.constants` reports on Android.
 */
export type AutostartVendor = 'huawei' | 'xiaomi' | 'other';

const VENDORS: ReadonlyArray<readonly [AutostartVendor, readonly string[]]> = [
  // EMUI: Settings > Battery > App launch. Honor's MagicOS moved it (under Apps or the
  // Optimizer, by version), so the note tells the user to search Settings for it.
  ['huawei', ['huawei', 'honor']],
  // MIUI and HyperOS: the app's own settings page has an Autostart switch.
  ['xiaomi', ['xiaomi', 'redmi', 'poco']],
  // ColorOS, realme UI, OxygenOS, Funtouch/OriginOS: the switch exists under other names.
  ['other', ['oppo', 'realme', 'oneplus', 'vivo', 'iqoo']],
];

export function autostartVendor(
  os: string,
  constants: { Manufacturer?: unknown; Brand?: unknown } | null | undefined,
): AutostartVendor | null {
  if (os !== 'android' || !constants) {
    return null;
  }

  const names = [constants.Manufacturer, constants.Brand]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim().toLowerCase());

  for (const [vendor, makers] of VENDORS) {
    if (names.some((name) => makers.includes(name))) {
      return vendor;
    }
  }

  return null;
}
