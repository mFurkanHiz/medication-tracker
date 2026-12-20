import { describe, expect, it } from 'vitest';
import { libraryHoldsAll, stillExpected } from './live';

const now = new Date('2026-12-20T09:00:00Z');
const daily = { notificationId: 'daily', triggerKind: 'daily', firesAt: null };
const weekly = { notificationId: 'weekly', triggerKind: 'weekly', firesAt: null };
const fired = { notificationId: 'fired', triggerKind: 'date', firesAt: '2026-12-20T08:00:00.000Z' };
const upcoming = { notificationId: 'upcoming', triggerKind: 'date', firesAt: '2026-12-21T08:00:00.000Z' };

describe('the reminders the library should still hold', () => {
  it('keeps repeating ones and one-offs still ahead', () => {
    expect(stillExpected([daily, weekly, fired, upcoming], now).map((row) => row.notificationId)).toEqual([
      'daily',
      'weekly',
      'upcoming',
    ]);
  });

  it('keeps a one-off whose time cannot be read', () => {
    expect(stillExpected([{ notificationId: 'odd', triggerKind: 'date', firesAt: null }], now)).toHaveLength(1);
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
