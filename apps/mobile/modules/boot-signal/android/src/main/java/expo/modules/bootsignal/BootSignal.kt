package expo.modules.bootsignal

import android.content.Context
import android.os.SystemClock
import android.provider.Settings

/**
 * The boot the phone is running in. Settings.Global.BOOT_COUNT increases by one on every
 * boot, needs no permission and exists from API 24 (the app's minimum); a vendor that does
 * not keep it answers -1, so the wall-clock boot time is kept as a fallback.
 */
internal object BootSignal {
  const val PREFERENCES = "medication_tracker_boot_signal"
  const val KEY_ANNOUNCED_COUNT = "announcedBootCount"
  const val KEY_ANNOUNCED_EPOCH_MS = "announcedBootEpochMs"

  data class Boot(val count: Int, val epochMs: Long)

  fun current(context: Context): Boot = Boot(
    count = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1),
    epochMs = System.currentTimeMillis() - SystemClock.elapsedRealtime(),
  )

  /** The boot BootSignalReceiver last saw announced; -1 for parts never recorded. */
  fun announced(context: Context): Boot {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    return Boot(
      count = preferences.getInt(KEY_ANNOUNCED_COUNT, -1),
      epochMs = preferences.getLong(KEY_ANNOUNCED_EPOCH_MS, -1L),
    )
  }
}
