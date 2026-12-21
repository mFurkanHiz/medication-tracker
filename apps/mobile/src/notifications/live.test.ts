import { describe, expect, it } from 'vitest';
import { armedWrongly, libraryHoldsAll, stillExpected, strays, type ArmedReminder } from './live';

const now = new Date('2026-12-20T09:00:00Z');
const daily = { notificationId: 'daily', planVersionId: 'p1', triggerKind: 'daily', firesAt: null };
const weekly = { notificationId: 'weekly', planVersionId: 'p2', triggerKind: 'weekly', firesAt: null };
const fired = { notificationId: 'fired', planVersionId: 'p3', triggerKind: 'date', firesAt: '2026-12-20T08:00:00.000Z' };
const upcoming = { notificationId: 'upcoming', planVersionId: 'p3', triggerKind: 'date', firesAt: '2026-12-21T08:00:00.000Z' };

describe('the reminders the library should still hold', () => {
  it('keeps repeating ones and one-offs still ahead', () => {
    expect(stillExpected([daily, weekly, fired, upcoming], now).map((row) => row.notificationId)).toEqual([
      'daily',
      'weekly',
      'upcoming',
    ]);
  });

  it('keeps a one-off whose time cannot be read', () => {
    expect(
      stillExpected([{ notificationId: 'odd', planVersionId: 'p4', triggerKind: 'date', firesAt: null }], now),
    ).toHaveLength(1);
  });

  it('does not count a one-off that already fired as missing', () => {
    // The library deletes it once fired; before this, that alone forced a full rebuild.
    expect(libraryHoldsAll([daily, fired, upcoming], new Set(['daily', 'upcoming']), now)).toBe(true);
  });

  it('notices a reminder that should be pending and is not', () => {
    expect(libraryHoldsAll([daily, upcoming], new Set(['upcoming']), now)).toBe(false);
    expect(libraryHoldsAll([daily, upcoming], new Set(['daily']), now)).toBe(false);
  });
});

describe('notifications the list does not know', () => {
  it('finds what the library holds beyond the list', () => {
    expect(strays([daily, upcoming], new Set(['daily', 'upcoming', 'left-over']))).toEqual(['left-over']);
  });

  it('finds nothing when the two agree, or the library holds less', () => {
    expect(strays([daily, upcoming], new Set(['daily', 'upcoming']))).toEqual([]);
    // A fired one-off the library already deleted is the other direction, not a stray.
    expect(strays([daily, fired], new Set(['daily']))).toEqual([]);
  });
});

describe('arming that does not match what the plans need now', () => {
  const slots = new Map([
    ['p1', 1],
    ['p2', 3],
  ]);

  const copy = (row: ArmedReminder, id: string): ArmedReminder => ({ ...row, notificationId: id });

  it('finds the 2026-12-21 phone: three daily triggers for each of three plans', () => {
    const rows: ArmedReminder[] = [];
    for (const plan of ['a', 'b', 'c']) {
      for (const n of [1, 2, 3]) {
        rows.push({ notificationId: `${plan}${n}`, planVersionId: plan, triggerKind: 'daily', firesAt: null });
      }
    }

    const oneEach = new Map([
      ['a', 1],
      ['b', 1],
      ['c', 1],
    ]);
    expect(armedWrongly(rows, oneEach)).toBe(true);
    expect(armedWrongly(rows.filter((row) => row.notificationId.endsWith('1')), oneEach)).toBe(false);
  });

  it('allows one weekly trigger per selected weekday, and no more', () => {
    const weeklyOnly = new Map([['p2', 3]]);
    const three = [copy(weekly, 'w1'), copy(weekly, 'w2'), copy(weekly, 'w3')];
    expect(armedWrongly(three, weeklyOnly)).toBe(false);
    expect(armedWrongly([...three, copy(weekly, 'w4')], weeklyOnly)).toBe(true);
  });

  it('finds two one-offs for the same version at the same instant', () => {
    const none = new Map<string, number>();
    expect(armedWrongly([upcoming, copy(upcoming, 'again')], none)).toBe(true);
    expect(armedWrongly([upcoming, fired], none)).toBe(false);
  });

  it('treats a repeating trigger for a version that needs none as one too many', () => {
    expect(armedWrongly([{ ...daily, planVersionId: 'gone' }], new Map())).toBe(true);
  });

  it('finds a version that needs a repeating trigger and holds only one-offs', () => {
    // Armed before its start date: a run of one-offs, then nothing once the run is used up.
    const startedSince = new Map([['p3', 1]]);
    expect(armedWrongly([fired, upcoming], startedSince)).toBe(true);
    expect(armedWrongly([], startedSince)).toBe(true);
  });

  it('finds fewer weekly triggers than selected weekdays', () => {
    expect(armedWrongly([copy(weekly, 'w1'), copy(weekly, 'w2')], new Map([['p2', 3]]))).toBe(true);
  });

  it('accepts what the arming loop itself produces', () => {
    expect(armedWrongly([daily, copy(weekly, 'w1'), copy(weekly, 'w2'), copy(weekly, 'w3'), fired, upcoming], slots)).toBe(false);
  });
});
