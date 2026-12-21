import { describe, expect, it } from 'vitest';
import { alarmsStoppedSince } from './guard';

describe('deciding whether a force stop took the alarms', () => {
  it('finds them lost when the marker placed next to them is gone', () => {
    // The 2026-12-21 EMUI case: three alarms armed, `am force-stop`, AlarmManager empty.
    expect(alarmsStoppedSince(true, false)).toBe(true);
  });

  it('keeps them while the marker is still pending', () => {
    // A reboot keeps the persisted marker; whether a reboot lost them is ./boot's question.
    expect(alarmsStoppedSince(true, true)).toBe(false);
  });

  it('changes nothing before the marker was ever placed', () => {
    // First run of this build or a fresh install: an absent marker says nothing yet.
    expect(alarmsStoppedSince(false, false)).toBe(false);
    expect(alarmsStoppedSince(false, true)).toBe(false);
  });

  it('changes nothing where the device cannot tell', () => {
    // iOS, the web, Node, or an older native build without the function.
    expect(alarmsStoppedSince(true, null)).toBe(false);
    expect(alarmsStoppedSince(false, null)).toBe(false);
  });
});
