package expo.modules.bootsignal

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context

/**
 * A marker that disappears when the app is force-stopped, so the app can tell that its
 * reminders' alarms went with it.
 *
 * A force stop (Settings → Force stop, `am force-stop`, or a vendor's battery manager doing
 * the same) removes every AlarmManager alarm of the app, and nothing announces it: the
 * notification library still lists the reminders as scheduled. The app cannot read its own
 * alarms back, so it keeps a stand-in that the same force stop removes: one JobScheduler job
 * that never runs. JobScheduler drops an app's jobs, persisted ones included, when the app
 * is force-stopped, and answers `getPendingJob` exactly, which a PendingIntent check cannot
 * (the system keeps a cancelled alarm's PendingIntent until it is garbage collected).
 *
 * The job is persisted, so a reboot keeps it: reboots are told apart by [BootSignal], and a
 * reboot the system announced must not look like a lost schedule.
 */
internal object AlarmGuard {
  /** Fixed and arbitrary: far above WorkManager's ids, which count up from zero. */
  const val JOB_ID = 0x4D54_A1A7

  /** Long enough never to come due; if it ever does, the job does nothing. */
  private const val NEVER_MS = 10L * 365 * 24 * 60 * 60 * 1000

  private fun scheduler(context: Context): JobScheduler? =
    context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler

  /** True while the marker is pending, false once it is gone, null when it cannot be told. */
  fun present(context: Context): Boolean? = try {
    scheduler(context)?.let { it.getPendingJob(JOB_ID) != null }
  } catch (error: RuntimeException) {
    null
  }

  /** Places the marker unless it is already there. True when it is in place afterwards. */
  fun arm(context: Context): Boolean = try {
    val scheduler = scheduler(context)
    when {
      scheduler == null -> false
      scheduler.getPendingJob(JOB_ID) != null -> true
      else -> scheduler.schedule(
        JobInfo.Builder(JOB_ID, ComponentName(context, AlarmGuardService::class.java))
          .setMinimumLatency(NEVER_MS)
          // Survives a reboot; needs RECEIVE_BOOT_COMPLETED, which app.json declares.
          .setPersisted(true)
          .build(),
      ) == JobScheduler.RESULT_SUCCESS
    }
  } catch (error: RuntimeException) {
    false
  }
}
