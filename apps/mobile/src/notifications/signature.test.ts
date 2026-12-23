import { describe, expect, it } from 'vitest';
import { dictionaries, type MessageKey } from '../lib/i18n';
import type { ReminderPlan } from './reminders';
import { planSignature, reminderText } from './signature';

const tr = (key: MessageKey) => dictionaries.tr[key];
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
    expect(planSignature(plan, tr)).toBe(planSignature({ ...plan }, tr));
  });

  it('changes when only the words change, so an armed alarm gets the new text', () => {
    const before = planSignature({ ...plan, doseLabel: '12/5' }, tr);
    expect(planSignature(plan, tr)).not.toBe(before);
    expect(planSignature({ ...plan, medicationName: 'Baska Ilac' }, tr)).not.toBe(planSignature(plan, tr));
    expect(planSignature({ ...plan, personName: 'Baska Kisi' }, tr)).not.toBe(planSignature(plan, tr));
    expect(planSignature(plan, en)).not.toBe(planSignature(plan, tr));
  });

  it('changes with the schedule, as before', () => {
    expect(planSignature({ ...plan, localTime: '09:00:00' }, tr)).not.toBe(planSignature(plan, tr));
  });

  it('carries the words the notification shows', () => {
    expect(reminderText(plan, en).body).toBe(`${en('reminderBodyPrefix')} Sentetik Ilac · 1 2/5 · Sentetik Kisi`);
  });
});
