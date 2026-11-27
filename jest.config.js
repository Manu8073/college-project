module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.ts', '**/?(*.)+(spec|test).ts'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.json' }]
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^.+\\.tflite$': '<rootDir>/__mocks__/assetMock.js',
    '^react-native-vision-camera$': '<rootDir>/__mocks__/visionCameraMock.js',
    '^vision-camera-resize-plugin$': '<rootDir>/__mocks__/resizePluginMock.js',
    '^react-native-worklets-core$': '<rootDir>/__mocks__/workletsCoreMock.js',
    '^react-native-fast-tflite$': '<rootDir>/__mocks__/tfliteMock.js',
    '^react-native-nitro-modules$': '<rootDir>/__mocks__/nitroModulesMock.js',
    '^expo-file-system$': '<rootDir>/__mocks__/expoFileSystemMock.js'
  }
};
