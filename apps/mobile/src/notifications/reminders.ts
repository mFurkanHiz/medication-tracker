import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { armNativeAlarmGuard, readNativeAlarmGuard, readNativeBootMark } from '../../modules/boot-signal';
import { META, readMeta, writeMeta } from '../data/database';
import type { Translate } from '../lib/i18n';
import { serialized } from '../lib/serial';
import { alarmsLostSince, parseBoot, serializeBoot, toBootMark } from './boot';
import { GUARD_ARMED, alarmsStoppedSince } from './guard';
import { armedWrongly, libraryHoldsAll, stillExpected, strays, type ArmedReminder } from './live';
import {
  canRepeatOnDevice,
  expoWeekdays,
  instantForWallClock,
  parseLocalTime,
  resolveDeviceZone,
  startOfDayParts,
  upcomingDueDays,
  type DueRule,
  type RecurrencePattern,
} from './schedule';

/**
 * Device-local medication reminders.
 *
 * What the installed `expo-notifications` (57.0.21) handles for us, verified from its
 * Android manifest rather than assumed: it declares `POST_NOTIFICATIONS` and
 * `RECEIVE_BOOT_COMPLETED` and registers a receiver for `BOOT_COMPLETED` and
 * `MY_PACKAGE_REPLACED`, so scheduled notifications survive a reboot and an app update
 * **where the vendor delivers those broadcasts**. On the owner's Huawei (EMUI 12,
 * 2026-10-12) it did not: after a reboot the app was never started, AlarmManager held no
 * alarm for it and a due reminder did not fire, while the library's own stored list still
 * reported them scheduled. This module therefore recognises that case itself (`./boot`,
 * from the `boot-signal` native module: the boot the phone runs in and the boot the system
 * last announced to the app) and re-arms every reminder on the first reconcile after a
 * reboot that was **not** announced, the first time the app comes to the foreground. A
 * reboot that was announced is left alone: the library has re-armed it already, and
 * cancelling a deferred alarm that is due but not yet delivered would move today's reminder
 * to tomorrow (why a timed re-arm was withdrawn from PR #71). Until the app is opened, a
 * phone whose vendor withholds the announcement stays silent: allowing the app to start by
 * itself (EMUI: Battery → App launch) is what closes that gap.
 *
 * A force stop removes the alarms too, and nothing announces that either (owner's Huawei,
 * 2026-12-21: AlarmManager empty, the Today screen still counting three reminders). The
 * reconcile places a marker the same force stop removes (`./guard`) and re-arms everything
 * when the marker it placed is gone. Until the app is opened again nothing can run: Android
 * starts nothing of a force-stopped app by itself.
 *
 * What it does **not** handle, and this module therefore must:
 *  - **Time-zone changes.** There is no `TIMEZONE_CHANGED` receiver. A repeating
 *    daily trigger fires on the device's wall clock, so moving the phone to another
 *    zone silently shifts every reminder. Reconciliation runs on every foreground and
 *    rebuilds the schedule when the device zone has changed.
 *  - **Plan changes.** A plan edited on another device arrives through sync; the
 *    schedule is rebuilt when the plan signature changes.
 *  - **A version's dates.** A repeating trigger never stops, so only a started,
 *    open-ended daily or weekly version gets one. A version with an end date, a future
 *    start, or a monthly or every-N-days pattern is scheduled as exact instants, which
 *    do stop — a plan the household ended on the web must not keep reminding here.
 *
 * The days themselves come from `./schedule`, which mirrors the server's rule and is
 * unit-tested; nothing in this file decides whether a day is due.
 *
 * Two deliberate limitations, stated rather than hidden:
 *  - The library does not request `SCHEDULE_EXACT_ALARM`, so Android may defer a
 *    reminder under Doze. These are adherence reminders, not alarms.
 *  - A plan with only a named period and no clock time gets **no** reminder. The
 *    product refuses to invent an hour for "evening", and a reminder would have to.
 */

export const CHANNEL_ID = 'medication-reminders';

/**
 * Without a handler a triggered notification is not presented at all while the app is
 * in the foreground — the SDK 57 documentation is explicit about this. Registered once
 * at module load so no screen can forget it.
 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    // Left on deliberately: `shouldPlaySound: false` suppresses the heads-up banner
    // entirely on Android regardless of channel importance, which would turn a
    // medication reminder into something the user never sees.
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export type ReminderPlan = {
  planVersionId: string;
  medicationName: string;
  personName: string;
  doseLabel: string;
  kind: 'Scheduled' | 'AsNeeded';
  pattern: RecurrencePattern;
  weekdayMask: number | null;
  intervalDays: number | null;
  dayOfMonth: number | null;
  intervalMonths: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  /** `HH:mm:ss`. Null means a named period only, which gets no reminder. */
  localTime: string | null;
  timeZoneId: string;
  /** Set aside by the household. A paused plan promises no doses, so it asks for none. */
  isPaused: boolean;
};

export type ReminderStatus = {
  permitted: boolean;
  scheduled: number;
  /** Plans skipped because they have no clock time to remind at. */
  skippedWithoutTime: number;
};

export { resolveDeviceZone } from './schedule';

export async function ensureChannelAsync(t: Translate): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }

  // Android refuses to display a notification that has no channel.
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: t('reminderChannelName'),
    description: t('reminderChannelDescription'),
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
    enableVibrate: true,
  });
}

export async function hasPermissionAsync(): Promise<boolean> {
  const status = await Notifications.getPermissionsAsync();
  return status.granted || status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

export async function requestPermissionAsync(): Promise<boolean> {
  const status = await Notifications.requestPermissionsAsync();
  return status.granted;
}

/**
 * Brings the scheduled notifications in line with the current plans.
 *
 * Cheap when nothing changed: a signature over the plans plus the device time zone is
 * compared against what was last scheduled, and the whole thing is skipped if they
 * match, no unannounced reboot has wiped the alarms since the last arming, the library
 * still lists the expected notifications, and no instant-based plan has run out of
 * scheduled occurrences.
 *
 * Calls run one at a time (several screens reconcile, sometimes at the same moment), so a
 * second call sees what the first one armed instead of arming everything again.
 */
export const reconcileReminders = serialized(reconcileRemindersNow);

async function reconcileRemindersNow(
  db: SQLiteDatabase,
  plans: readonly ReminderPlan[],
  t: Translate,
  now: Date,
): Promise<ReminderStatus> {
  const permitted = await hasPermissionAsync();
  if (!permitted) {
    // Without permission there is nothing to schedule. Any stale schedule from a
    // previous grant is cleared so the device does not keep firing after a revoke, and
    // the signature is forgotten so the next reconcile with permission arms everything
    // at once instead of finding an empty list "unchanged".
    await clearOurs(db);
    await writeMeta(db, META.reminderSignature, '');
    return { permitted: false, scheduled: 0, skippedWithoutTime: 0 };
  }

  await ensureChannelAsync(t);

  const deviceZone = resolveDeviceZone();
  const signature = signatureFor(plans);
  const previousSignature = await readMeta(db, META.reminderSignature);
  const previousZone = await readMeta(db, META.reminderTimeZone);
  const currentBoot = toBootMark(readNativeBootMark());
  const storedBoot = await readMeta(db, META.reminderBootMark);
  const guardPresent = readNativeAlarmGuard();
  const armedWithGuard = (await readMeta(db, META.reminderAlarmGuard)) === GUARD_ARMED;
  const alarmsLost =
    alarmsLostSince(parseBoot(storedBoot), currentBoot) || alarmsStoppedSince(armedWithGuard, guardPresent);
  // Called once the alarms are in place. Records the boot they now belong to (rebuilt below
  // in this boot, or, when the reconcile leaves them alone, re-armed by the library in this
  // boot or untouched since), then places the force-stop marker. The marker goes in after
  // the alarms, so a force stop between the two is still caught on the next reconcile.
  const rememberArming = async () => {
    if (currentBoot !== null) {
      const value = serializeBoot(currentBoot);
      if (value !== storedBoot) {
        await writeMeta(db, META.reminderBootMark, value);
      }
    }

    // Only when the marker is known to be gone, or was never placed: with an unreadable
    // answer a marker placed earlier is left as it is, so a later reconcile that can read
    // it still sees a force stop instead of a fresh marker hiding it.
    if (guardPresent === false || !armedWithGuard) {
      // Arming is a no-op when the marker is already pending; recorded once it is in place.
      if (armNativeAlarmGuard() && !armedWithGuard) {
        await writeMeta(db, META.reminderAlarmGuard, GUARD_ARMED);
      }
    }
  };

  const known = await db.getAllAsync<ArmedReminder>(
    'SELECT notification_id AS notificationId, plan_version_id AS planVersionId, trigger_kind AS triggerKind, fires_at AS firesAt FROM reminders',
  );

  // After an unannounced reboot or a force stop the OS alarms are gone whatever the
  // library's list says, so nothing short of arming again is enough.
  if (!alarmsLost && signature === previousSignature && deviceZone === previousZone) {
    const live = await Notifications.getAllScheduledNotificationsAsync();
    const liveIds = new Set(live.map((request) => request.identifier));

    // The library still holds everything that should be pending (a one-off that already
    // fired is done, not missing) and nothing else, each version holds the triggers it
    // needs today, and nothing about the plans or the device's zone has changed. Leave it alone: a rebuild would
    // cancel live alarms, including a deferred one that is due but not yet delivered.
    if (
      libraryHoldsAll(known, liveIds, now) &&
      strays(known, liveIds).length === 0 &&
      !armedWrongly(known, repeatingSlots(plans, deviceZone, now)) &&
      !(await needsTopUp(db, plans, deviceZone, now))
    ) {
      await rememberArming();
      return {
        permitted: true,
        scheduled: stillExpected(known, now).length,
        skippedWithoutTime: plans.filter(withoutTime).length,
      };
    }
  }

  await clearOurs(db);

  let scheduled = 0;
  let skippedWithoutTime = 0;

  for (const plan of plans) {
    if (!schedulable(plan)) {
      continue;
    }

    if (withoutTime(plan)) {
      skippedWithoutTime += 1;
      continue;
    }

    const [hour, minute] = parseLocalTime(plan.localTime!);
    const content = {
      title: t('reminderTitle'),
      body: `${t('reminderBodyPrefix')} ${plan.medicationName} · ${plan.doseLabel} · ${plan.personName}`,
      data: { planVersionId: plan.planVersionId },
    };

    const rule = ruleOf(plan);

    if (repeatsOnDevice(plan, deviceZone, now)) {
      if (plan.pattern === 'Daily') {
        scheduled += await schedule(db, plan, content, 'daily', signature, null, {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          channelId: CHANNEL_ID,
          hour,
          minute,
        });
        continue;
      }

      if (plan.pattern === 'SelectedWeekdays' && plan.weekdayMask !== null) {
        for (const weekday of expoWeekdays(plan.weekdayMask)) {
          scheduled += await schedule(db, plan, content, 'weekly', signature, null, {
            type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
            channelId: CHANNEL_ID,
            weekday,
            hour,
            minute,
          });
        }
        continue;
      }
    }

    // Everything else — every-N-days, the monthly patterns, a version with an end or a
    // future start, or a plan anchored to another zone — is a bounded run of exact
    // instants, topped up on later reconciles.
    for (const instant of upcomingInstants(rule, plan.timeZoneId, hour, minute, now)) {
      scheduled += await schedule(db, plan, content, 'date', signature, instant, {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        channelId: CHANNEL_ID,
        date: instant,
      });
    }
  }

  await writeMeta(db, META.reminderSignature, signature);
  await writeMeta(db, META.reminderTimeZone, deviceZone);
  await rememberArming();

  return { permitted: true, scheduled, skippedWithoutTime };
}

/**
 * Cancels every notification this app scheduled, and forgets them: the ones in the list,
 * then whatever else the library still holds. Only the reminders are ever scheduled here,
 * so anything left is a stray (see {@link strays}) that no list entry would cancel.
 */
export async function clearOurs(db: SQLiteDatabase): Promise<void> {
  const rows = await db.getAllAsync<{ notificationId: string }>(
    'SELECT notification_id AS notificationId FROM reminders',
  );

  for (const row of rows) {
    // A notification the OS already dropped is not an error worth failing over.
    await Notifications.cancelScheduledNotificationAsync(row.notificationId).catch(() => undefined);
  }

  await Notifications.cancelAllScheduledNotificationsAsync().catch(() => undefined);
  await db.execAsync('DELETE FROM reminders;');
}

async function schedule(
  db: SQLiteDatabase,
  plan: ReminderPlan,
  content: { title: string; body: string; data: Record<string, unknown> },
  kind: 'daily' | 'weekly' | 'date',
  signature: string,
  firesAt: Date | null,
  trigger: Notifications.NotificationTriggerInput,
): Promise<number> {
  try {
    const identifier = await Notifications.scheduleNotificationAsync({ content, trigger });

    await db.runAsync(
      'INSERT INTO reminders (notification_id, plan_version_id, trigger_kind, fires_at, signature) VALUES (?, ?, ?, ?, ?)',
      identifier,
      plan.planVersionId,
      kind,
      firesAt ? firesAt.toISOString() : null,
      signature,
    );

    return 1;
  } catch {
    // One plan failing to schedule must not stop the rest; the next reconcile retries.
    return 0;
  }
}

/**
 * Whether an instant-based plan still asks for days it has no notification for.
 *
 * A bounded run of instants is exhausted either because the last of them fired — in
 * which case the OS list is already shorter than ours and the caller rebuilds — or
 * because none were scheduled yet. This catches the second case without rebuilding
 * every foreground for a version that has simply ended.
 */
async function needsTopUp(
  db: SQLiteDatabase,
  plans: readonly ReminderPlan[],
  deviceZone: string,
  now: Date,
): Promise<boolean> {
  const pending = await db.getAllAsync<{ planVersionId: string; count: number }>(
    "SELECT plan_version_id AS planVersionId, count(*) AS count FROM reminders WHERE trigger_kind = 'date' AND fires_at > ? GROUP BY plan_version_id",
    now.toISOString(),
  );
  const pendingByPlan = new Map(pending.map((row) => [row.planVersionId, row.count]));

  return plans.some((plan) => {
    if (!schedulable(plan) || withoutTime(plan)) {
      return false;
    }

    if (repeatsOnDevice(plan, deviceZone, now)) {
      return false;
    }

    const rule = ruleOf(plan);

    if ((pendingByPlan.get(plan.planVersionId) ?? 0) > 0) {
      return false;
    }

    const [hour, minute] = parseLocalTime(plan.localTime!);
    return upcomingInstants(rule, plan.timeZoneId, hour, minute, now).length > 0;
  });
}

/**
 * Whether a version gets a repeating OS trigger rather than a run of exact instants. A
 * repeating trigger is only correct when the plan's zone is the device's (the OS fires on
 * device wall-clock) and the version repeats without end. One predicate for arming,
 * topping up and {@link repeatingSlots}. It depends on the day: a version armed before its
 * start got one-offs and needs a repeating trigger from then on, which `armedWrongly`
 * notices.
 */
function repeatsOnDevice(plan: ReminderPlan, deviceZone: string, now: Date): boolean {
  return plan.timeZoneId === deviceZone && canRepeatOnDevice(ruleOf(plan), startOfDayParts(now, plan.timeZoneId));
}

/** How many repeating triggers each plan version needs now: what the arming loop would arm. */
function repeatingSlots(plans: readonly ReminderPlan[], deviceZone: string, now: Date): Map<string, number> {
  const slots = new Map<string, number>();

  for (const plan of plans) {
    if (!schedulable(plan) || withoutTime(plan) || !repeatsOnDevice(plan, deviceZone, now)) {
      continue;
    }

    if (plan.pattern === 'Daily') {
      slots.set(plan.planVersionId, 1);
    } else if (plan.pattern === 'SelectedWeekdays' && plan.weekdayMask !== null) {
      slots.set(plan.planVersionId, expoWeekdays(plan.weekdayMask).length);
    }
  }

  return slots;
}

/**
 * Whether this plan should hold notifications at all.
 *
 * Used by BOTH the scheduling loop and {@link signatureFor}, deliberately. The signature
 * decides whether to reconcile at all, so if the two disagreed about a plan the schedule
 * could never be corrected: pausing a plan would leave the signature unchanged, the
 * reconcile would early-return, and the phone would keep reminding for a plan the
 * household had put down. One predicate means they cannot drift apart.
 */
function schedulable(plan: ReminderPlan): boolean {
  return plan.kind === 'Scheduled' && !plan.isPaused;
}

function withoutTime(plan: ReminderPlan): boolean {
  return plan.kind === 'Scheduled' && !plan.localTime;
}

function ruleOf(plan: ReminderPlan): DueRule {
  return {
    kind: plan.kind,
    pattern: plan.pattern,
    weekdayMask: plan.weekdayMask,
    intervalDays: plan.intervalDays,
    dayOfMonth: plan.dayOfMonth,
    intervalMonths: plan.intervalMonths,
    effectiveFrom: plan.effectiveFrom,
    effectiveTo: plan.effectiveTo,
    isPaused: plan.isPaused,
  };
}

/** The next instants a version is due at, in the future only, bounded by the horizon. */
function upcomingInstants(rule: DueRule, zone: string, hour: number, minute: number, now: Date): Date[] {
  return upcomingDueDays(rule, startOfDayParts(now, zone))
    .map((day) => instantForWallClock(day, hour, minute, zone))
    .filter((instant) => instant.getTime() > now.getTime());
}

/**
 * A stable fingerprint of everything that determines the schedule, so an unchanged
 * plan set costs one string comparison instead of a full reschedule.
 */
function signatureFor(plans: readonly ReminderPlan[]): string {
  return plans
    .filter(schedulable)
    .map((plan) =>
      [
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
      ].join(':'),
    )
    .sort()
    .join('|');
}
