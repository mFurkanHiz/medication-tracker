package expo.modules.bootsignal

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Remembers the boot the system announced, so the app can tell an unannounced one. */
class BootSignalReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val boot = BootSignal.current(context)
    context.getSharedPreferences(BootSignal.PREFERENCES, Context.MODE_PRIVATE)
      .edit()
      .putInt(BootSignal.KEY_ANNOUNCED_COUNT, boot.count)
      .putLong(BootSignal.KEY_ANNOUNCED_EPOCH_MS, boot.epochMs)
      .apply()
  }
}
