import { describe, expect, it } from 'vitest';
import { BOOT_EPOCH_TOLERANCE_MS, alarmsLostSince, parseBoot, sameBoot, serializeBoot, toBootMark } from './boot';

const T = 1_797_700_000_000;
const HOUR = 3_600_000;

describe('reading the boot mark', () => {
  it('keeps the current boot and the announced one', () => {
    expect(toBootMark({ bootCount: 12, bootEpochMs: T, announcedBootCount: 12, announcedBootEpochMs: T + 20 })).toEqual({
      count: 12,
      epochMs: T,
      announced: { count: 12, epochMs: T + 20 },
    });
  });

  it('drops what the device could not supply', () => {
    // BOOT_COUNT answers -1 where a vendor does not keep it; -1 also marks "never announced".
    expect(toBootMark({ bootCount: -1, bootEpochMs: T, announcedBootCount: -1, announcedBootEpochMs: -1 })).toEqual({
      count: null,
      epochMs: T,
      announced: { count: null, epochMs: null },
    });
    expect(toBootMark({ bootCount: 3.5, bootEpochMs: Number.NaN })).toBeNull();
    expect(toBootMark(null)).toBeNull();
  });

  it('survives a round trip through the snapshot meta table', () => {
    const boot = { count: 7, epochMs: null };
    expect(parseBoot(serializeBoot(boot))).toEqual(boot);
  });

  it('treats a missing or damaged stored value as unknown', () => {
    expect(parseBoot(null)).toBeNull();
    expect(parseBoot('')).toBeNull();
    expect(parseBoot('not json')).toBeNull();
    expect(parseBoot('{"count":-1,"epochMs":0}')).toBeNull();
  });
});

describe('comparing boots', () => {
  it('trusts the count over the boot time when both are known', () => {
    // A manual clock change moves the computed boot time but not the count.
    expect(sameBoot({ count: 41, epochMs: T }, { count: 41, epochMs: T + 2 * BOOT_EPOCH_TOLERANCE_MS })).toBe(true);
    expect(sameBoot({ count: 41, epochMs: T }, { count: 42, epochMs: T })).toBe(false);
  });

  it('falls back to the boot time without a count', () => {
    expect(sameBoot({ count: null, epochMs: T }, { count: null, epochMs: T + BOOT_EPOCH_TOLERANCE_MS })).toBe(true);
    expect(sameBoot({ count: null, epochMs: T }, { count: null, epochMs: T + BOOT_EPOCH_TOLERANCE_MS + 1 })).toBe(false);
  });

  it('says nothing when the readings cannot be compared', () => {
    expect(sameBoot({ count: 41, epochMs: null }, { count: null, epochMs: T })).toBeNull();
  });
});

describe('deciding whether the alarms were lost', () => {
  const armedIn = { count: 41, epochMs: T };

  it('keeps them in the same boot', () => {
    expect(alarmsLostSince(armedIn, { count: 41, epochMs: T + 30_000, announced: { count: 41, epochMs: T } })).toBe(false);
  });

  it('finds them lost after a reboot the system never announced', () => {
    // The 2026-10-12 EMUI case: armed, `adb reboot`, no BOOT_COMPLETED for the app.
    expect(alarmsLostSince(armedIn, { count: 42, epochMs: T + HOUR, announced: { count: 41, epochMs: T } })).toBe(true);
    expect(alarmsLostSince(armedIn, { count: 42, epochMs: T + HOUR, announced: { count: null, epochMs: null } })).toBe(true);
  });

  it('leaves them alone after an announced reboot, which the library already re-armed', () => {
    // Re-arming here could cancel a deferred alarm that is due but not yet delivered.
    expect(alarmsLostSince(armedIn, { count: 42, epochMs: T + HOUR, announced: { count: 42, epochMs: T + HOUR + 15_000 } })).toBe(false);
  });

  it('does the same by boot time where the vendor keeps no count', () => {
    const noCount = { count: null, epochMs: T };
    const rebooted = T + HOUR;
    expect(alarmsLostSince(noCount, { count: null, epochMs: rebooted, announced: { count: null, epochMs: T } })).toBe(true);
    expect(alarmsLostSince(noCount, { count: null, epochMs: rebooted, announced: { count: null, epochMs: rebooted + 5_000 } })).toBe(false);
  });

  it('changes nothing on the first run of this build', () => {
    // An update keeps the alarms (and the library re-arms on MY_PACKAGE_REPLACED).
    expect(alarmsLostSince(null, { count: 42, epochMs: T, announced: { count: null, epochMs: null } })).toBe(false);
  });

  it('changes nothing where the device cannot tell', () => {
    // iOS, the web and Node have no native module.
    expect(alarmsLostSince(armedIn, null)).toBe(false);
    expect(alarmsLostSince({ count: 41, epochMs: null }, { count: null, epochMs: T, announced: { count: null, epochMs: null } })).toBe(false);
  });
});
