const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Support .tflite models and .txt label files in assets/models/
config.resolver.assetExts.push('tflite', 'txt');

module.exports = config;
