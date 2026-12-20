package expo.modules.bootsignal

import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Tells the app which boot of the phone it is running in, so it can recognise a reboot
 * that the vendor did not announce (no BOOT_COMPLETED delivered) and re-arm its reminders.
 *
 * Settings.Global.BOOT_COUNT is a counter the system increases on every boot; it needs no
 * permission and exists from API 24, the app's minimum. Some vendors may not keep it, so
 * the wall-clock boot time is returned too as a fallback.
 */
class BootSignalModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MedicationTrackerBootSignal")

    Function("getBootMark") {
      val resolver = appContext.reactContext?.contentResolver
      val bootCount = resolver?.let { Settings.Global.getInt(it, Settings.Global.BOOT_COUNT, -1) } ?: -1
      val bootEpochMs = System.currentTimeMillis() - SystemClock.elapsedRealtime()

      mapOf(
        "bootCount" to bootCount,
        "bootEpochMs" to bootEpochMs.toDouble(),
      )
    }
  }
}
