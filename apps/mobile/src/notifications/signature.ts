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
 * Everything about one plan that an armed reminder carries: when it fires, and the plan's
 * own words in it. The reconcile leaves armed reminders alone while this is unchanged, so
 * the words belong here too — without them, a renamed medicine or person, or an app update
 * that writes an amount differently (7/5 was "12/5" before 1.2.0), kept the old text on a
 * daily alarm until something else forced a rebuild.
 *
 * The translated title and prefix are left out on purpose. The language is not saved and
 * every start runs in Turkish until someone taps EN, so including them would cancel and
 * re-arm every alarm twice per start for an English reader — and a rebuild drops a
 * deferred alarm that is due but not yet delivered.
 */
export function planSignature(plan: ReminderPlan): string {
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
    plan.medicationName,
    plan.doseLabel,
    plan.personName,
  ]);
}
