package expo.modules.bootsignal

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Tells the app which boot of the phone it is running in and which boot the system last
 * announced to it (BootSignalReceiver), so the app re-arms its reminders only when the
 * phone restarted without the announcement that lets the notification library re-arm them.
 */
class BootSignalModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MedicationTrackerBootSignal")

    Function("getBootMark") {
      val context = appContext.reactContext ?: return@Function null
      val current = BootSignal.current(context)
      val announced = BootSignal.announced(context)

      mapOf(
        "bootCount" to current.count,
        "bootEpochMs" to current.epochMs.toDouble(),
        "announcedBootCount" to announced.count,
        "announcedBootEpochMs" to announced.epochMs.toDouble(),
      )
    }
  }
}
