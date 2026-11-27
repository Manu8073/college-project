const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Expo config plugin to add Android 11+ <queries> for SpeechRecognizer
 * (RecognitionService and RECOGNIZE_SPEECH).
 */
module.exports = function withSpeechQueries(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    if (!manifest.queries) {
      manifest.queries = [{}];
    }
    const queriesBlock = manifest.queries[0];
    if (!queriesBlock.intent) {
      queriesBlock.intent = [];
    }

    const requiredActions = [
      'android.speech.RecognitionService',
      'android.speech.action.RECOGNIZE_SPEECH',
    ];

    for (const actionName of requiredActions) {
      const exists = queriesBlock.intent.some((intent) =>
        intent.action?.some((a) => a.$?.['android:name'] === actionName)
      );
      if (!exists) {
        queriesBlock.intent.push({
          action: [{ $: { 'android:name': actionName } }],
        });
      }
    }

    return cfg;
  });
};
