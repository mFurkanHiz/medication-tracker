package expo.modules.bootsignal

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Tells the app which boot of the phone it is running in and which boot the system last
 * announced to it (BootSignalReceiver), so the app re-arms its reminders only when the
 * phone restarted without the announcement that lets the notification library re-arm them;
 * and whether the app was force-stopped since it last armed them (AlarmGuard).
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

    // Whether AlarmGuard's marker is still pending: false after a force stop, which took the
    // reminders' alarms with it; null when the device cannot tell.
    Function("isAlarmGuardPresent") {
      val context = appContext.reactContext ?: return@Function null
      AlarmGuard.present(context)
    }

    // Places the marker next to freshly armed reminders. True when it is in place.
    Function("armAlarmGuard") {
      val context = appContext.reactContext ?: return@Function false
      AlarmGuard.arm(context)
    }
  }
}
