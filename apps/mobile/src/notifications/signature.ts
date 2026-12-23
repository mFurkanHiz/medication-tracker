import type { Translate } from '../lib/i18n';
import type { ReminderPlan } from './reminders';

/** The words a plan's reminder shows. */
export function reminderText(plan: ReminderPlan, t: Translate): { title: string; body: string } {
  return {
    title: t('reminderTitle'),
    body: `${t('reminderBodyPrefix')} ${plan.medicationName} · ${plan.doseLabel} · ${plan.personName}`,
  };
}

/**
 * Everything about one plan that an armed reminder carries: when it fires, and what it
 * says. The reconcile leaves armed reminders alone while this is unchanged, so the
 * wording belongs here too — without it, a renamed medicine, another language, or an
 * app update that writes an amount differently (7/5 was "12/5" before 1.2.0) kept the
 * old text on a daily alarm until something else forced a rebuild.
 */
export function planSignature(plan: ReminderPlan, t: Translate): string {
  const text = reminderText(plan, t);
  return JSON.stringify([
    plan.planVersionId,
    plan.pattern,
    plan.weekdayMask ?? '',
    plan.intervalDays ?? '',
    plan.dayOfMonth ?? '',
    plan.intervalMonths ?? '',
    plan.localTime ?? '',
    plan.effectiveFrom ?? '',
    plan.effectiveTo ?? '',
    plan.timeZoneId,
    text.title,
    text.body,
  ]);
}
