package com.blindassistnav.audio

import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Native Android Text-to-Speech module using android.speech.tts.TextToSpeech.
 * Works offline when an English TTS voice is installed on the Android device.
 */
class OfflineTtsModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext),
  TextToSpeech.OnInitListener {

  private var tts: TextToSpeech? = null
  private var isReady = false
  private val pendingPromises = ConcurrentHashMap<String, Promise>()
  private var pendingSpeak: Pair<String, Promise>? = null

  override fun getName(): String = "OfflineTts"

  private fun ensureTtsInitialized() {
    if (tts != null) return
    tts = TextToSpeech(reactApplicationContext.applicationContext, this)
  }

  override fun onInit(status: Int) {
    if (status == TextToSpeech.SUCCESS) {
      val res = tts?.setLanguage(Locale("en", "IN"))
      if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
        tts?.setLanguage(Locale.US)
      }
      tts?.setSpeechRate(0.95f)
      tts?.setPitch(1.0f)
      tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}

        override fun onDone(utteranceId: String?) {
          utteranceId?.let { pendingPromises.remove(it)?.resolve(true) }
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          utteranceId?.let { pendingPromises.remove(it)?.resolve(false) }
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
          utteranceId?.let { pendingPromises.remove(it)?.resolve(false) }
        }
      })
      isReady = true
      pendingSpeak?.let { (text, p) ->
        pendingSpeak = null
        speak(text, p)
      }
    } else {
      pendingSpeak?.second?.resolve(false)
      pendingSpeak = null
    }
  }

  @ReactMethod
  fun speak(text: String, promise: Promise) {
    ensureTtsInitialized()
    val engine = tts
    if (!isReady || engine == null) {
      pendingSpeak?.second?.resolve(false)
      pendingSpeak = Pair(text, promise)
      return
    }
    val utteranceId = UUID.randomUUID().toString()
    pendingPromises[utteranceId] = promise
    val params = Bundle()
    val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
    if (result == TextToSpeech.ERROR) {
      pendingPromises.remove(utteranceId)?.resolve(false)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    try {
      pendingSpeak?.second?.resolve(false)
      pendingSpeak = null
      tts?.stop()
      tts?.shutdown()
      tts = null
      isReady = false
      pendingPromises.values.forEach { it.resolve(false) }
      pendingPromises.clear()
      promise.resolve(true)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  override fun invalidate() {
    super.invalidate()
    try {
      tts?.stop()
      tts?.shutdown()
    } catch (_: Exception) {
    }
    tts = null
    isReady = false
  }
}

