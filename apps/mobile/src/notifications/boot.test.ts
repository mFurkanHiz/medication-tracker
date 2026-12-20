import { describe, expect, it } from 'vitest';
import { BOOT_EPOCH_TOLERANCE_MS, parseBootMark, rebootedSince, serializeBootMark, toBootMark } from './boot';

describe('reading the boot mark', () => {
  it('keeps a usable count and boot time', () => {
    expect(toBootMark({ bootCount: 12, bootEpochMs: 1_797_700_000_000 })).toEqual({ count: 12, epochMs: 1_797_700_000_000 });
  });

  it('drops what the device could not supply', () => {
    // Settings.Global.BOOT_COUNT answers -1 when a vendor does not keep it.
    expect(toBootMark({ bootCount: -1, bootEpochMs: 1_797_700_000_000 })).toEqual({ count: null, epochMs: 1_797_700_000_000 });
    expect(toBootMark({ bootCount: 3.5, bootEpochMs: Number.NaN })).toBeNull();
    expect(toBootMark(null)).toBeNull();
  });

  it('survives a round trip through the snapshot meta table', () => {
    const mark = { count: 7, epochMs: null };
    expect(parseBootMark(serializeBootMark(mark))).toEqual(mark);
  });

  it('treats a missing or damaged stored value as unknown', () => {
    expect(parseBootMark(null)).toBeNull();
    expect(parseBootMark('')).toBeNull();
    expect(parseBootMark('not json')).toBeNull();
  });
});

describe('deciding whether the phone has restarted', () => {
  const armed = { count: 41, epochMs: 1_797_700_000_000 };

  it('is the same boot when the count is the same', () => {
    expect(rebootedSince(armed, { count: 41, epochMs: armed.epochMs + 30_000 })).toBe(false);
  });

  it('is a reboot when the count moved on', () => {
    // The 2026-10-12 case: armed before `adb reboot`, app opened after it.
    expect(rebootedSince(armed, { count: 42, epochMs: armed.epochMs + 3_600_000 })).toBe(true);
  });

  it('trusts the count over the boot time when both are known', () => {
    // A manual clock change moves the computed boot time but not the count.
    expect(rebootedSince(armed, { count: 41, epochMs: armed.epochMs + 2 * BOOT_EPOCH_TOLERANCE_MS })).toBe(false);
  });

  it('falls back to the boot time when the vendor keeps no count', () => {
    const noCount = { count: null, epochMs: armed.epochMs };
    expect(rebootedSince(noCount, { count: null, epochMs: armed.epochMs + BOOT_EPOCH_TOLERANCE_MS - 1 })).toBe(false);
    expect(rebootedSince(noCount, { count: null, epochMs: armed.epochMs + BOOT_EPOCH_TOLERANCE_MS + 1 })).toBe(true);
  });

  it('arms once under a known boot when nothing was stored yet', () => {
    expect(rebootedSince(null, armed)).toBe(true);
  });

  it('changes nothing where the device cannot tell', () => {
    // iOS, the web and Node have no native module: no extra re-arming there.
    expect(rebootedSince(armed, null)).toBe(false);
    expect(rebootedSince(null, null)).toBe(false);
    expect(rebootedSince({ count: 41, epochMs: null }, { count: null, epochMs: armed.epochMs })).toBe(false);
  });
});
