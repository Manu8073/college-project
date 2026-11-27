const { withProjectBuildGradle } = require('@expo/config-plugins');

const CAMERAX_VERSION = '1.5.0-alpha03';
const MARKER = '// @netra-camerax-resolution';

module.exports = function withCameraXResolution(config) {
  return withProjectBuildGradle(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(MARKER)) {
      return modConfig;
    }

    const injection = `
${MARKER}
subprojects {
  configurations.all {
    resolutionStrategy {
      force "androidx.camera:camera-core:${CAMERAX_VERSION}"
      force "androidx.camera:camera-camera2:${CAMERAX_VERSION}"
      force "androidx.camera:camera-lifecycle:${CAMERAX_VERSION}"
      force "androidx.camera:camera-video:${CAMERAX_VERSION}"
      force "androidx.camera:camera-view:${CAMERAX_VERSION}"
      force "androidx.camera:camera-extensions:${CAMERAX_VERSION}"
      force "androidx.camera:camera-mlkit-vision:${CAMERAX_VERSION}"
    }
  }
}
`;
    modConfig.modResults.contents = `${contents}\n${injection}`;
    return modConfig;
  });
};
