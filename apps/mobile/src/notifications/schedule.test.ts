import { describe, expect, it } from 'vitest';
import {
  canRepeatOnDevice,
  dueDaysFrom,
  formatDay,
  governedVersions,
  instantForWallClock,
  isDueOn,
  parseDay,
  startOfDayParts,
  upcomingDueDays,
  type DueRule,
} from './schedule';

/**
 * Mirrors the server's PlanEndTests and MonthlyRecurrenceTests, case by case. A day the
 * web shows a dose and a day the phone reminds must be the same day; these are the days.
 */

const TODAY = parseDay('2026-10-05'); // a Monday

function rule(overrides: Partial<DueRule>): DueRule {
  return {
    kind: 'Scheduled',
    pattern: 'Daily',
    weekdayMask: null,
    intervalDays: null,
    dayOfMonth: null,
    intervalMonths: null,
    effectiveFrom: null,
    effectiveTo: null,
    isPaused: false,
    ...overrides,
  };
}

const due = (r: DueRule, day: string) => isDueOn(r, parseDay(day));
const days = (list: { year: number; month: number; day: number }[]) => list.map(formatDay);

describe('a plan on a day of the month', () => {
  const onThe31st = rule({ pattern: 'DayOfMonth', dayOfMonth: 31 });

  it('lands on the day it was written for', () => {
    expect(due(onThe31st, '2026-01-31')).toBe(true);
    expect(due(onThe31st, '2026-03-31')).toBe(true);
    expect(due(onThe31st, '2026-03-30')).toBe(false);
  });

  it('lands on the last day of a shorter month instead of being skipped', () => {
    expect(due(onThe31st, '2026-02-28')).toBe(true);
    expect(due(onThe31st, '2026-02-27')).toBe(false);
    expect(due(onThe31st, '2026-04-30')).toBe(true);
    expect(due(onThe31st, '2028-02-29')).toBe(true);
    expect(due(onThe31st, '2028-02-28')).toBe(false);
  });
});

describe('a plan every N months', () => {
  it('counts calendar months from its start day, clamped like the server', () => {
    const everyTwo = rule({ pattern: 'EveryNMonths', intervalMonths: 2, effectiveFrom: '2026-01-31' });

    expect(due(everyTwo, '2026-01-31')).toBe(true);
    expect(due(everyTwo, '2026-02-28')).toBe(false);
    expect(due(everyTwo, '2026-03-31')).toBe(true);
    expect(due(everyTwo, '2026-04-30')).toBe(false);
    expect(due(everyTwo, '2026-05-31')).toBe(true);
  });

  it('is not due before it started, and every third month after', () => {
    const everyThree = rule({ pattern: 'EveryNMonths', intervalMonths: 3, effectiveFrom: '2026-01-15' });

    expect(due(everyThree, '2025-10-15')).toBe(false);
    expect(due(everyThree, '2026-01-15')).toBe(true);
    expect(due(everyThree, '2026-04-15')).toBe(true);
    expect(due(everyThree, '2026-05-15')).toBe(false);
    expect(due(everyThree, '2026-07-15')).toBe(true);
  });

  it('schedules only the anniversaries that fall inside the scan window', () => {
    const yearly = rule({ pattern: 'EveryNMonths', intervalMonths: 12, effectiveFrom: '2026-10-05' });

    expect(days(upcomingDueDays(yearly, TODAY))).toEqual(['2026-10-05', '2027-10-05']);
  });
});

describe('the patterns the phone already knew', () => {
  it('counts every N days from the start date', () => {
    const everyThree = rule({ pattern: 'EveryNDays', intervalDays: 3, effectiveFrom: '2026-10-01' });

    expect(due(everyThree, '2026-09-28')).toBe(false);
    expect(due(everyThree, '2026-10-01')).toBe(true);
    expect(due(everyThree, '2026-10-02')).toBe(false);
    expect(due(everyThree, '2026-10-04')).toBe(true);
    expect(due(everyThree, '2026-10-07')).toBe(true);
  });

  it('reads the weekday mask with Monday as bit 0', () => {
    const mondays = rule({ pattern: 'SelectedWeekdays', weekdayMask: 1 });
    const sundays = rule({ pattern: 'SelectedWeekdays', weekdayMask: 1 << 6 });

    expect(due(mondays, '2026-10-05')).toBe(true);
    expect(due(mondays, '2026-10-06')).toBe(false);
    expect(due(sundays, '2026-10-04')).toBe(true);
  });
});

describe('a version bounded by its dates', () => {
  it('is due through its end day and on no day after it', () => {
    const ended = rule({ effectiveTo: '2026-10-10' });

    expect(due(ended, '2026-10-10')).toBe(true);
    expect(due(ended, '2026-10-11')).toBe(false);
    expect(days(dueDaysFrom(ended, TODAY, 30))).toEqual([
      '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10',
    ]);
  });

  it('asks for nothing before it starts', () => {
    const later = rule({ effectiveFrom: '2026-10-08' });

    expect(due(later, '2026-10-07')).toBe(false);
    expect(due(later, '2026-10-08')).toBe(true);
    expect(days(upcomingDueDays(later, TODAY))[0]).toBe('2026-10-08');
  });

  it('asks for nothing at all once ended, even on a daily pattern', () => {
    const endedLastWeek = rule({ effectiveTo: '2026-09-30' });

    expect(upcomingDueDays(endedLastWeek, TODAY)).toEqual([]);
  });
});

describe('what places no reminders', () => {
  it('a paused version', () => {
    expect(upcomingDueDays(rule({ isPaused: true }), TODAY)).toEqual([]);
  });

  it('an as-needed plan, which is available but never due', () => {
    const asNeeded = rule({ kind: 'AsNeeded' });

    expect(due(asNeeded, '2026-10-05')).toBe(true);
    expect(upcomingDueDays(asNeeded, TODAY)).toEqual([]);
  });
});

describe('the reminder horizon', () => {
  it('holds fourteen days of a daily plan', () => {
    const daily = upcomingDueDays(rule({}), TODAY);

    expect(daily).toHaveLength(14);
    expect(formatDay(daily[0])).toBe('2026-10-05');
    expect(formatDay(daily[13])).toBe('2026-10-18');
  });

  it('holds every monthly occurrence inside the scan window, on the clamped day', () => {
    const fifteenth = upcomingDueDays(rule({ pattern: 'DayOfMonth', dayOfMonth: 15 }), TODAY);

    expect(days(fifteenth).slice(0, 2)).toEqual(['2026-10-15', '2026-11-15']);
    expect(fifteenth).toHaveLength(13);
    expect(fifteenth.every((day) => day.day === 15)).toBe(true);
  });
});

describe('when a repeating OS trigger is exact', () => {
  it('only for a started, open-ended daily or weekly version', () => {
    expect(canRepeatOnDevice(rule({}), TODAY)).toBe(true);
    expect(canRepeatOnDevice(rule({ pattern: 'SelectedWeekdays', weekdayMask: 5 }), TODAY)).toBe(true);
    expect(canRepeatOnDevice(rule({ effectiveFrom: '2026-10-05' }), TODAY)).toBe(true);
  });

  it('never for a version with an end, a future start, a monthly pattern or a pause', () => {
    expect(canRepeatOnDevice(rule({ effectiveTo: '2026-12-31' }), TODAY)).toBe(false);
    expect(canRepeatOnDevice(rule({ effectiveFrom: '2026-10-06' }), TODAY)).toBe(false);
    expect(canRepeatOnDevice(rule({ pattern: 'DayOfMonth', dayOfMonth: 1 }), TODAY)).toBe(false);
    expect(canRepeatOnDevice(rule({ pattern: 'EveryNDays', intervalDays: 2, effectiveFrom: '2026-10-01' }), TODAY)).toBe(false);
    expect(canRepeatOnDevice(rule({ isPaused: true }), TODAY)).toBe(false);
  });
});

describe('wall clocks', () => {
  it('turns a local time into the instant the server would', () => {
    expect(instantForWallClock(parseDay('2026-01-15'), 8, 0, 'Europe/Istanbul').toISOString())
      .toBe('2026-01-15T05:00:00.000Z');
  });

  it('moves a time that does not exist on a spring-forward day an hour later', () => {
    // Berlin skips 02:00–03:00 on 2026-03-29; 02:30 becomes 03:30 CEST, as on the server.
    expect(instantForWallClock(parseDay('2026-03-29'), 2, 30, 'Europe/Berlin').toISOString())
      .toBe('2026-03-29T01:30:00.000Z');
  });

  it('picks the standard-time occurrence of a time that happens twice on a fall-back day', () => {
    // Berlin repeats 02:00–03:00 on 2026-10-25; the server resolves 02:30 as CET.
    expect(instantForWallClock(parseDay('2026-10-25'), 2, 30, 'Europe/Berlin').toISOString())
      .toBe('2026-10-25T01:30:00.000Z');
  });

  it('reads the calendar day in the plan zone, not in UTC', () => {
    expect(formatDay(startOfDayParts(new Date('2026-10-05T22:30:00Z'), 'Europe/Istanbul')))
      .toBe('2026-10-06');
  });
});

/**
 * Mirrors the server's `ScheduledSlots.Governing`: the highest-numbered version that had
 * started by a day governs it, while it has not ended. On the phone the rule is applied
 * ahead of time, as a window per version.
 */
describe('the governing-version rule across a plan\'s versions', () => {
  const versioned = (versionNumber: number, overrides: Partial<DueRule>) => ({ ...rule(overrides), versionNumber });

  it('bounds an earlier version by the day before the next one starts, and leaves the last one alone', () => {
    const [first, second] = governedVersions([versioned(1, {}), versioned(2, { effectiveFrom: '2026-10-20' })]);
    expect(first.effectiveTo).toBe('2026-10-19');
    expect(second).toEqual(versioned(2, { effectiveFrom: '2026-10-20' }));
  });

  it('reminds on every day up to a future-dated edit from the version in force, never twice on one day', () => {
    const versions = governedVersions([versioned(1, {}), versioned(2, { effectiveFrom: '2026-10-08' })]);
    const days = versions.flatMap((version) =>
      upcomingDueDays(version, TODAY).map((day) => `${version.versionNumber}:${formatDay(day)}`),
    );

    expect(days.slice(0, 5)).toEqual(['1:2026-10-05', '1:2026-10-06', '1:2026-10-07', '2:2026-10-08', '2:2026-10-09']);
    expect(new Set(days.map((entry) => entry.split(':')[1])).size).toBe(days.length);
  });

  it('drops a version a later one supersedes from the beginning', () => {
    const numbers = (versions: ReturnType<typeof versioned>[]) => governedVersions(versions).map((v) => v.versionNumber);

    expect(numbers([versioned(1, {}), versioned(2, {})])).toEqual([2]);
    expect(numbers([versioned(1, { effectiveFrom: '2026-10-10' }), versioned(2, { effectiveFrom: '2026-10-10' })])).toEqual([2]);
    expect(numbers([versioned(1, { effectiveFrom: '2026-10-10' }), versioned(2, { effectiveFrom: '2026-10-01' })])).toEqual([2]);
  });

  it('keeps an end of its own that comes first, and the days after it ask nothing of anyone', () => {
    const [first, second] = governedVersions([
      versioned(1, { effectiveTo: '2026-10-06' }),
      versioned(2, { effectiveFrom: '2026-10-20' }),
    ]);

    expect(first.effectiveTo).toBe('2026-10-06');
    expect(isDueOn(first, parseDay('2026-10-10'))).toBe(false);
    expect(isDueOn(second, parseDay('2026-10-10'))).toBe(false);
  });

  it('hands each day to the highest-numbered version that had started, whatever order it was given', () => {
    const governed = governedVersions([
      versioned(3, { effectiveFrom: '2026-10-01' }),
      versioned(1, {}),
      versioned(2, { effectiveFrom: '2026-10-10' }),
    ]);

    expect(governed.map((v) => [v.versionNumber, v.effectiveTo])).toEqual([[1, '2026-09-30'], [3, null]]);
  });

  it('lets only the last version repeat on the device', () => {
    const [only] = governedVersions([versioned(1, {})]);
    expect(only).toEqual(versioned(1, {}));
    expect(canRepeatOnDevice(only, TODAY)).toBe(true);

    const [earlier, latest] = governedVersions([versioned(1, {}), versioned(2, { effectiveFrom: '2026-10-20' })]);
    expect(canRepeatOnDevice(earlier, TODAY)).toBe(false);
    expect(canRepeatOnDevice(latest, TODAY)).toBe(false);
  });

  // A plan edited on the phone: the server's version and the one queued under its own
  // pending id, as readReminderPlans hands them over before the server has heard.
  const withId = (planVersionId: string, versionNumber: number, overrides: Partial<DueRule>) => ({
    ...versioned(versionNumber, overrides),
    planVersionId,
  });

  it('keeps the server version reminding until a queued edit dated ahead begins', () => {
    const governed = governedVersions([
      withId('server-v1', 1, { effectiveFrom: '2026-10-01' }),
      withId('pending:plan-1:2', 2, { effectiveFrom: '2026-10-08' }),
    ]);

    expect(governed.map((v) => [v.planVersionId, v.effectiveFrom, v.effectiveTo])).toEqual([
      ['server-v1', '2026-10-01', '2026-10-07'],
      ['pending:plan-1:2', '2026-10-08', null],
    ]);
  });

  it('gives two queued edits, each under its own pending id, a span each', () => {
    const governed = governedVersions([
      withId('server-v1', 1, {}),
      withId('pending:plan-1:2', 2, { effectiveFrom: '2026-10-08' }),
      withId('pending:plan-1:3', 3, { effectiveFrom: '2026-10-12' }),
    ]);

    expect(governed.map((v) => [v.planVersionId, v.effectiveTo])).toEqual([
      ['server-v1', '2026-10-07'],
      ['pending:plan-1:2', '2026-10-11'],
      ['pending:plan-1:3', null],
    ]);

    const days = governed.flatMap((version) =>
      upcomingDueDays(version, TODAY).map((day) => `${version.versionNumber}:${formatDay(day)}`),
    );
    expect(days.slice(0, 9)).toEqual([
      '1:2026-10-05', '1:2026-10-06', '1:2026-10-07',
      '2:2026-10-08', '2:2026-10-09', '2:2026-10-10', '2:2026-10-11',
      '3:2026-10-12', '3:2026-10-13',
    ]);
    expect(new Set(days.map((entry) => entry.split(':')[1])).size).toBe(days.length);
  });
});
