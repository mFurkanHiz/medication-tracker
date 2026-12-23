import { describe, expect, it } from 'vitest';
import { buildCountLines } from './counting';

/**
 * The counting form as the server's lines. The rule a correction adds: a row still
 * holding what the corrected count recorded is not sent, because the server measures it
 * against the balance now and would undo every dose recorded since. All data synthetic.
 */
describe('buildCountLines', () => {
  it('reads every filled row exactly and leaves blank rows alone', () => {
    expect(buildCountLines({ m1: '12', 'm2:b7': '7,5', m3: '' })).toEqual({
      ok: true,
      lines: [
        { medicationDefinitionId: 'm1', observedNumerator: 12, observedDenominator: 1 },
        { medicationDefinitionId: 'm2', observedNumerator: 15, observedDenominator: 2, packageId: 'b7' },
      ],
    });
  });

  it('refuses the whole count over one unreadable row, and an empty one', () => {
    expect(buildCountLines({ m1: '12', m2: 'twelve' })).toEqual({ ok: false, error: 'countingInvalidAmount' });
    expect(buildCountLines({ m1: '-1' })).toEqual({ ok: false, error: 'countingInvalidAmount' });
    expect(buildCountLines({ m1: ' ' })).toEqual({ ok: false, error: 'countingNothingEntered' });
  });

  it('sends only the rows a correction changed from the recorded count', () => {
    // Monday: A counted 30, B counted 10. Doses of A since then are kept: A is not sent.
    const seed = { mA: '30', mB: '10', 'mC:b1': '1/2' };

    expect(buildCountLines({ mA: '30', mB: '12', 'mC:b1': '0,5' }, seed)).toEqual({
      ok: true,
      lines: [{ medicationDefinitionId: 'mB', observedNumerator: 12, observedDenominator: 1 }],
    });
  });

  it('says nothing changed when a correction is sent as it was prefilled', () => {
    expect(buildCountLines({ mA: '30', mB: '10' }, { mA: '30', mB: '10' })).toEqual({
      ok: false,
      error: 'countingNothingChanged',
    });
  });

  it('sends a row the correction added, which the recorded count did not have', () => {
    expect(buildCountLines({ mA: '30', 'mA:b2': '4' }, { mA: '30' })).toEqual({
      ok: true,
      lines: [{ medicationDefinitionId: 'mA', observedNumerator: 4, observedDenominator: 1, packageId: 'b2' }],
    });
  });
});
