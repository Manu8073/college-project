package com.blindassistnav.audio

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Native Android online Speech-to-Text module.
 * Targets GoogleTTSRecognitionService when available (avoids AiAi error 11 disconnects
 * on Android 13+) and falls back to RecognizerIntent.ACTION_RECOGNIZE_SPEECH if needed.
 */
class OnlineSttModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val REQUEST_CODE_SPEECH = 49123
    private const val GOOGLE_TTS_PKG = "com.google.android.tts"
    private const val GOOGLE_TTS_SVC =
      "com.google.android.apps.speech.tts.googletts.service.GoogleTTSRecognitionService"
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var activePromise: Promise? = null
  private var timeoutRunnable: Runnable? = null
  private var pendingLanguageTag: String = "en-IN"

  private val activityListener: ActivityEventListener = object : BaseActivityEventListener() {
    override fun onActivityResult(
      activity: Activity,
      requestCode: Int,
      resultCode: Int,
      data: Intent?,
    ) {
      if (requestCode != REQUEST_CODE_SPEECH) return
      val p = activePromise ?: return
      activePromise = null
      if (resultCode == Activity.RESULT_OK && data != null) {
        val matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
        val arr = Arguments.createArray()
        matches?.forEach { arr.pushString(it) }
        p.resolve(arr)
      } else {
        p.resolve(Arguments.createArray())
      }
    }
  }

  init {
    reactContext.addActivityEventListener(activityListener)
  }

  override fun getName(): String = "OnlineStt"

  @ReactMethod
  fun isAvailable(promise: Promise) {
    mainHandler.post {
      val available = SpeechRecognizer.isRecognitionAvailable(reactContext)
      promise.resolve(available)
    }
  }

  @ReactMethod
  fun stopListening() {
    mainHandler.post {
      cancelTimeout()
      try {
        recognizer?.stopListening()
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun cancelListening() {
    mainHandler.post {
      cancelTimeout()
      try {
        recognizer?.cancel()
      } catch (_: Exception) {
      }
      activePromise?.resolve(Arguments.createArray())
      activePromise = null
    }
  }

  @ReactMethod
  fun startListening(languageTag: String, maxDurationMs: Int, promise: Promise) {
    mainHandler.post {
      if (activePromise != null) {
        promise.reject("ALREADY_LISTENING", "Speech recognizer is already active.")
        return@post
      }

      if (!SpeechRecognizer.isRecognitionAvailable(reactContext)) {
        promise.reject("STT_UNAVAILABLE", "Speech recognition is not available on this device.")
        return@post
      }

      pendingLanguageTag = languageTag.ifBlank { "en-IN" }
      activePromise = promise
      startHeadlessRecognizer(pendingLanguageTag, maxDurationMs)
    }
  }

  private fun createBestSpeechRecognizer(): SpeechRecognizer {
    val googleComponent = ComponentName(GOOGLE_TTS_PKG, GOOGLE_TTS_SVC)
    return try {
      val info = reactContext.packageManager.getServiceInfo(googleComponent, 0)
      if (info.enabled) {
        SpeechRecognizer.createSpeechRecognizer(reactContext, googleComponent)
      } else {
        SpeechRecognizer.createSpeechRecognizer(reactContext)
      }
    } catch (_: PackageManager.NameNotFoundException) {
      SpeechRecognizer.createSpeechRecognizer(reactContext)
    } catch (_: Exception) {
      SpeechRecognizer.createSpeechRecognizer(reactContext)
    }
  }

  private fun startHeadlessRecognizer(languageTag: String, maxDurationMs: Int) {
    try {
      recognizer?.destroy()
      val sr = createBestSpeechRecognizer()
      recognizer = sr

      sr.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}

        override fun onError(error: Int) {
          cancelTimeout()
          val p = activePromise ?: return
          when (error) {
            SpeechRecognizer.ERROR_NO_MATCH,
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {
              activePromise = null
              p.resolve(Arguments.createArray())
            }
            11 -> { // ERROR_SERVER_DISCONNECTED -> fall back to RecognizerIntent activity
              try {
                recognizer?.destroy()
              } catch (_: Exception) {
              }
              recognizer = null
              launchIntentFallback(languageTag)
            }
            SpeechRecognizer.ERROR_NETWORK,
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> {
              activePromise = null
              p.reject("STT_NETWORK_ERROR", "Internet connection is required for voice recognition.")
            }
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
              activePromise = null
              p.reject("STT_PERMISSION_ERROR", "Microphone permission is required.")
            }
            else -> {
              activePromise = null
              p.reject("STT_ERROR", "Speech recognition error code: $error")
            }
          }
        }

        override fun onResults(results: Bundle?) {
          cancelTimeout()
          val p = activePromise ?: return
          activePromise = null
          val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
          val arr = Arguments.createArray()
          matches?.forEach { arr.pushString(it) }
          p.resolve(arr)
        }
      })

      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(
          RecognizerIntent.EXTRA_LANGUAGE_MODEL,
          RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
        )
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, reactContext.packageName)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 2500L)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L)
        putExtra(
          RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
          1500L,
        )
      }

      val timeout = Runnable {
        try {
          recognizer?.stopListening()
        } catch (_: Exception) {
        }
      }
      timeoutRunnable = timeout
      mainHandler.postDelayed(timeout, maxDurationMs.toLong())

      sr.startListening(intent)
    } catch (e: Exception) {
      cancelTimeout()
      launchIntentFallback(languageTag)
    }
  }

  private fun launchIntentFallback(languageTag: String) {
    val activity = reactContext.currentActivity
    val p = activePromise
    if (activity == null || p == null) {
      activePromise = null
      p?.reject(
        "STT_SERVER_DISCONNECTED",
        "Voice recognition service disconnected. Please tap Voice to try again.",
      )
      return
    }
    try {
      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(
          RecognizerIntent.EXTRA_LANGUAGE_MODEL,
          RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
        )
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
        putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak your destination")
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
      }
      activity.startActivityForResult(intent, REQUEST_CODE_SPEECH)
    } catch (e: Exception) {
      activePromise = null
      p.reject("STT_FALLBACK_ERROR", e.message ?: "Could not launch voice input.")
    }
  }

  private fun cancelTimeout() {
    timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
    timeoutRunnable = null
  }

  override fun invalidate() {
    super.invalidate()
    reactContext.removeActivityEventListener(activityListener)
    mainHandler.post {
      cancelTimeout()
      try {
        recognizer?.destroy()
      } catch (_: Exception) {
      }
      recognizer = null
      activePromise = null
    }
  }
}
