const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require('@expo/config-plugins');

const PROGUARD_MARKER = '# @netra-release-keep-rules';

const RELEASE_KEEP_RULES = `
${PROGUARD_MARKER}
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
`;

const UNUSED_PERMISSIONS_TO_REMOVE = [
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.ACCESS_LOCAL_NETWORK',
  'android.permission.READ_PHONE_STATE',
];

const RELEASE_SIGNING_BLOCK = `        release {
            def netraStoreFile = findProperty('NETRA_STORE_FILE')
            def netraStorePassword = findProperty('NETRA_STORE_PASSWORD')
            def netraKeyAlias = findProperty('NETRA_KEY_ALIAS')
            def netraKeyPassword = findProperty('NETRA_KEY_PASSWORD')
            def isReleaseTask = gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }
            if (isReleaseTask && (!netraStoreFile || !netraStorePassword || !netraKeyAlias || !netraKeyPassword)) {
                throw new GradleException(
                    "Missing release signing properties. Set NETRA_STORE_FILE, NETRA_STORE_PASSWORD, " +
                    "NETRA_KEY_ALIAS, and NETRA_KEY_PASSWORD in ~/.gradle/gradle.properties."
                )
            }
            if (netraStoreFile && netraStorePassword && netraKeyAlias && netraKeyPassword) {
                def resolvedStore = netraStoreFile.toString().startsWith('~/')
                    ? System.getProperty('user.home') + netraStoreFile.toString().substring(1)
                    : netraStoreFile.toString()
                def keystoreFile = file(resolvedStore)
                if (isReleaseTask && !keystoreFile.exists()) {
                    throw new GradleException("Release keystore not found at: " + keystoreFile.absolutePath)
                }
                storeFile keystoreFile
                storePassword netraStorePassword.toString()
                keyAlias netraKeyAlias.toString()
                keyPassword netraKeyPassword.toString()
            }
        }`;

module.exports = function withReleaseReadiness(config) {
  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    // 1. Add release signingConfig reading ~/.gradle/gradle.properties (never fallback to debug)
    if (!contents.includes('NETRA_STORE_FILE')) {
      contents = contents.replace(
        /signingConfigs\s*\{\s*\n\s*debug\s*\{[\s\S]*?\n\s*\}\s*\n\s*\}/,
        (match) => match.replace(/\n\s*\}$/, `\n${RELEASE_SIGNING_BLOCK}\n    }`)
      );
    }

    // 2. Point buildTypes.release to signingConfigs.release
    contents = contents.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/,
      '$1signingConfig signingConfigs.release'
    );

    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 3. Persist R8/ProGuard keep rules across prebuild
  config = withDangerousMod(config, [
    'android',
    (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const current = fs.readFileSync(proguardPath, 'utf8');
        if (!current.includes(PROGUARD_MARKER)) {
          fs.writeFileSync(proguardPath, current.trimEnd() + '\n' + RELEASE_KEEP_RULES, 'utf8');
        }
      }
      return modConfig;
    },
  ]);

  // 4. Strip unused permissions from merged AndroidManifest.xml
  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }
    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }

    // Remove any direct entries for unused permissions, then add tools:node="remove"
    manifest['uses-permission'] = manifest['uses-permission'].filter(
      (p) => !UNUSED_PERMISSIONS_TO_REMOVE.includes(p.$?.['android:name'])
    );
    for (const perm of UNUSED_PERMISSIONS_TO_REMOVE) {
      manifest['uses-permission'].push({
        $: {
          'android:name': perm,
          'tools:node': 'remove',
        },
      });
    }
    return modConfig;
  });

  return config;
};
