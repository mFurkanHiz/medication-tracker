import { describe, expect, it } from 'vitest';
import { dictionaries, type MessageKey } from '../lib/i18n';
import type { ReminderPlan } from './reminders';
import { planSignature, reminderText } from './signature';

const en = (key: MessageKey) => dictionaries.en[key];

const plan: ReminderPlan = {
  planVersionId: 'v1',
  medicationName: 'Sentetik Ilac',
  personName: 'Sentetik Kisi',
  doseLabel: '1 2/5',
  kind: 'Scheduled',
  pattern: 'Daily',
  weekdayMask: null,
  intervalDays: null,
  dayOfMonth: null,
  intervalMonths: null,
  effectiveFrom: '2026-12-01',
  effectiveTo: null,
  localTime: '08:00:00',
  timeZoneId: 'Europe/Istanbul',
  isPaused: false,
};

describe('a reminder signature', () => {
  it('is stable for an unchanged plan', () => {
    expect(planSignature(plan)).toBe(planSignature({ ...plan }));
  });

  it("changes when only the plan's words change, so an armed alarm gets the new text", () => {
    const before = planSignature({ ...plan, doseLabel: '12/5' });
    expect(planSignature(plan)).not.toBe(before);
    expect(planSignature({ ...plan, medicationName: 'Baska Ilac' })).not.toBe(planSignature(plan));
    expect(planSignature({ ...plan, personName: 'Baska Kisi' })).not.toBe(planSignature(plan));
  });

  it('does not depend on the language, which is not saved and starts in Turkish', () => {
    // planSignature takes no translator at all; the words it covers are the plan's own.
    expect(planSignature.length).toBe(1);
  });

  it('changes with the schedule, as before', () => {
    expect(planSignature({ ...plan, localTime: '09:00:00' })).not.toBe(planSignature(plan));
  });

  it('carries the words the notification shows', () => {
    expect(reminderText(plan, en).body).toBe(`${en('reminderBodyPrefix')} Sentetik Ilac · 1 2/5 · Sentetik Kisi`);
  });
});
