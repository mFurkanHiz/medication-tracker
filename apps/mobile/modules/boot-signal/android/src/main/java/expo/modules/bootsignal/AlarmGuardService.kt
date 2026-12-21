package expo.modules.bootsignal

import android.app.job.JobParameters
import android.app.job.JobService

/**
 * The service JobScheduler requires behind [AlarmGuard]'s marker job. The job is only ever
 * looked up, never meant to run; if its decade-long delay should pass, it finishes at once.
 */
class AlarmGuardService : JobService() {
  override fun onStartJob(params: JobParameters?): Boolean = false

  override fun onStopJob(params: JobParameters?): Boolean = false
}
