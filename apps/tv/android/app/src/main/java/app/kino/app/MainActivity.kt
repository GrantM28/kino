package app.kino.app

import android.view.KeyEvent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactApplication
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "KinoTV"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  /**
   * Remotes with number buttons: React Native's TV events don't include them,
   * so digits (and . and delete, on remotes that have them) go to JavaScript as
   * a "KinoKey" event, for typing a server address or a channel number. The
   * key still goes on to Android as well.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_DOWN) {
      val key = when (event.keyCode) {
        in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> (event.keyCode - KeyEvent.KEYCODE_0).toString()
        in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> (event.keyCode - KeyEvent.KEYCODE_NUMPAD_0).toString()
        KeyEvent.KEYCODE_PERIOD, KeyEvent.KEYCODE_NUMPAD_DOT -> "."
        KeyEvent.KEYCODE_DEL -> "delete"
        else -> null
      }
      if (key != null) {
        (application as? ReactApplication)?.reactHost?.currentReactContext?.emitDeviceEvent("KinoKey", key)
      }
    }
    return super.dispatchKeyEvent(event)
  }
}
