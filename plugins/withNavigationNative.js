const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
  withMainApplication,
} = require('@expo/config-plugins');

const NDK_VERSION = '28.2.13676358';

const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.VIBRATE',
  'android.permission.RECORD_AUDIO',
  'android.permission.CAMERA',
];

const NATIVE_PACKAGES = [
  { importLine: 'import com.netra.app.audio.OfflineTtsPackage', addLine: 'add(OfflineTtsPackage())' },
  { importLine: 'import com.netra.app.audio.OnlineSttPackage', addLine: 'add(OnlineSttPackage())' },
  { importLine: 'import com.netra.app.routing.OfflineRoutingPackage', addLine: 'add(OfflineRoutingPackage())' },
];

function copyKotlinSources(projectRoot, androidRoot) {
  const srcBase = path.join(projectRoot, 'plugins', 'navigation-native');
  const destBase = path.join(androidRoot, 'app', 'src', 'main', 'java', 'com', 'netra', 'app');

  for (const subDir of ['audio', 'routing']) {
    const fromDir = path.join(srcBase, subDir);
    const toDir = path.join(destBase, subDir);
    if (!fs.existsSync(fromDir)) continue;
    fs.mkdirSync(toDir, { recursive: true });
    for (const file of fs.readdirSync(fromDir)) {
      if (!file.endsWith('.kt')) continue;
      const content = fs
        .readFileSync(path.join(fromDir, file), 'utf8')
        .replace(/com\.blindassistnav/g, 'com.netra.app');
      fs.writeFileSync(path.join(toDir, file), content, 'utf8');
    }
  }
}

module.exports = function withNavigationNative(config) {
  config = withDangerousMod(config, [
    'android',
    (modConfig) => {
      copyKotlinSources(
        modConfig.modRequest.projectRoot,
        modConfig.modRequest.platformProjectRoot
      );
      return modConfig;
    },
  ]);

  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    for (const pkg of NATIVE_PACKAGES) {
      if (!contents.includes(pkg.importLine)) {
        contents = contents.replace(
          /package com\.netra\.app\s*\n/,
          (match) => `${match}\n${pkg.importLine}\n`
        );
      }
      if (!contents.includes(pkg.addLine)) {
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          (match) => `${match}\n          ${pkg.addLine}`
        );
      }
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }
    for (const perm of REQUIRED_PERMISSIONS) {
      const exists = manifest['uses-permission'].some(
        (p) => p.$?.['android:name'] === perm
      );
      if (!exists) {
        manifest['uses-permission'].push({ $: { 'android:name': perm } });
      }
    }

    if (!manifest.queries) {
      manifest.queries = [{}];
    }
    const queriesBlock = manifest.queries[0];
    if (!queriesBlock.intent) {
      queriesBlock.intent = [];
    }
    const recognitionAction = 'android.speech.RecognitionService';
    const hasRecognition = queriesBlock.intent.some((intent) =>
      intent.action?.some((a) => a.$?.['android:name'] === recognitionAction)
    );
    if (!hasRecognition) {
      queriesBlock.intent.push({
        action: [{ $: { 'android:name': recognitionAction } }],
      });
    }

    return modConfig;
  });

  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (/ndkVersion\s+/.test(contents)) {
      contents = contents.replace(
        /ndkVersion\s+[^\r\n]+/,
        `ndkVersion "${NDK_VERSION}"`
      );
    } else {
      contents = contents.replace(
        /android\s*\{/,
        `android {\n    ndkVersion "${NDK_VERSION}"`
      );
    }
    if (!contents.includes("noCompress 'tflite'") && !contents.includes('noCompress "tflite"')) {
      if (/androidResources\s*\{/.test(contents)) {
        contents = contents.replace(
          /androidResources\s*\{/,
          "androidResources {\n        noCompress 'tflite'"
        );
      } else {
        contents = contents.replace(
          /android\s*\{/,
          "android {\n    androidResources {\n        noCompress 'tflite'\n    }"
        );
      }
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  config = withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    const idx = props.findIndex(
      (p) => p.type === 'property' && p.key === 'expo.useLegacyPackaging'
    );
    if (idx >= 0) {
      props[idx].value = 'false';
    } else {
      props.push({ type: 'property', key: 'expo.useLegacyPackaging', value: 'false' });
    }
    return modConfig;
  });

  return config;
};
