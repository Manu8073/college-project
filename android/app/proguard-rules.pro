# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# @netra-release-keep-rules
# VisionCamera & Frame Processors
-keep class com.mrousavy.camera.** { *; }
-keepclassmembers class * { @com.mrousavy.camera.frameprocessors.* <methods>; }

# react-native-worklets-core
-keep class com.worklets.** { *; }
-keep class com.facebook.jni.** { *; }

# react-native-fast-tflite & NitroModules
-keep class com.margelo.nitro.** { *; }
-keep class org.tensorflow.lite.** { *; }

# vision-camera-resize-plugin
-keep class com.visioncameraresizeplugin.** { *; }

# MapLibre
-keep class org.maplibre.** { *; }
-keep class com.mapbox.mapboxsdk.** { *; }

# react-native-vosk
-keep class org.vosk.** { *; }
-keep class com.reactnativevosk.** { *; }
-keep class com.sun.jna.** { *; }
-dontwarn java.awt.**

# ML Kit Text Recognition
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_text_common.** { *; }
-keep class com.rnmlkittextrecognition.** { *; }

# Netra Navigation Native Modules
-keep class com.netra.app.audio.** { *; }
-keep class com.netra.app.routing.** { *; }

# Hermes & Expo Modules
-keep class com.facebook.hermes.** { *; }
-keep class expo.modules.** { *; }
