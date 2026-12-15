package app.kino.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.os.Build
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

/**
 * What this TV can play, from its decoders: the server plays a file as it is
 * only when the TV can decode it in hardware, and converts it otherwise.
 */
class KinoDeviceModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "KinoDevice"

  /** The app's version, build number and commit, for Settings → About. */
  override fun getConstants(): Map<String, Any> = mapOf(
    "versionName" to BuildConfig.VERSION_NAME,
    "versionCode" to BuildConfig.VERSION_CODE,
    "commit" to BuildConfig.COMMIT,
  )

  @ReactMethod
  fun capabilities(promise: Promise) {
    try {
      val decoders = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { !it.isEncoder }
      fun hardware(info: MediaCodecInfo): Boolean =
        if (Build.VERSION.SDK_INT >= 29) info.isHardwareAccelerated
        else !info.name.startsWith("OMX.google.") && !info.name.startsWith("c2.android.")
      fun decoders(mime: String) = decoders.filter { info -> info.supportedTypes.any { it.equals(mime, ignoreCase = true) } }
      fun has(mime: String, needHardware: Boolean) = decoders(mime).any { !needHardware || hardware(it) }
      fun hasProfile(mime: String, profile: Int) = decoders(mime).filter { hardware(it) }.any { info ->
        info.getCapabilitiesForType(mime).profileLevels.any { it.profile == profile }
      }

      val video = Arguments.createArray()
      if (has("video/avc", false)) video.pushString("h264")
      if (has("video/hevc", true)) video.pushString("hevc")
      if (has("video/x-vnd.on2.vp8", false)) video.pushString("vp8")
      if (has("video/x-vnd.on2.vp9", true)) video.pushString("vp9")
      if (has("video/av01", true)) video.pushString("av1")

      // Dolby audio plays if the TV decodes it or can pass it to a receiver or soundbar.
      val passthrough = mutableSetOf<Int>()
      if (Build.VERSION.SDK_INT >= 23) {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        for (device in audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
          if (device.type == AudioDeviceInfo.TYPE_HDMI || device.type == AudioDeviceInfo.TYPE_HDMI_ARC ||
            (Build.VERSION.SDK_INT >= 31 && device.type == AudioDeviceInfo.TYPE_HDMI_EARC)) {
            device.encodings.forEach { passthrough.add(it) }
          }
        }
      }
      val audio = Arguments.createArray()
      if (has("audio/mp4a-latm", false)) audio.pushString("aac")
      if (has("audio/mpeg", false)) audio.pushString("mp3")
      if (has("audio/opus", false)) audio.pushString("opus")
      if (has("audio/vorbis", false)) audio.pushString("vorbis")
      if (has("audio/flac", false)) audio.pushString("flac")
      if (has("audio/ac3", false) || passthrough.contains(AudioFormat.ENCODING_AC3)) audio.pushString("ac3")
      if (has("audio/eac3", false) || passthrough.contains(AudioFormat.ENCODING_E_AC3)) audio.pushString("eac3")

      val containers = Arguments.createArray()
      listOf("mp4", "mkv", "webm").forEach { containers.pushString(it) }

      val result = Arguments.createMap()
      result.putArray("containers", containers)
      result.putArray("videoCodecs", video)
      result.putArray("audioCodecs", audio)
      result.putBoolean(
        "tenBit",
        hasProfile("video/hevc", CodecProfileLevel.HEVCProfileMain10) ||
          hasProfile("video/x-vnd.on2.vp9", CodecProfileLevel.VP9Profile2) ||
          (Build.VERSION.SDK_INT >= 29 && hasProfile("video/av01", CodecProfileLevel.AV1ProfileMain10)),
      )
      result.putBoolean("nativeHls", true)
      promise.resolve(result)
    } catch (error: Throwable) {
      promise.reject("capabilities", error.message, error)
    }
  }
}

class KinoDevicePackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(KinoDeviceModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
