// @ts-check
import tseslint from 'typescript-eslint';

export default tseslint.config(
  ...tseslint.configs.recommended,
  {
    ignores: [
      'node_modules/',
      '.expo/',
      'android/',
      'ios/',
      'dist/',
      'backend/',
      'coverage/'
    ]
  },
  {
    files: ['**/*.js'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off'
    }
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_'
        }
      ],
      '@typescript-eslint/no-require-imports': 'off',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-speech-recognition',
              message: 'Architecture violation: Only src/core/VoiceController.ts is permitted to import expo-speech-recognition.'
            },
            {
              name: 'react-native-tts',
              message: 'Architecture violation: Only src/core/VoiceController.ts is permitted to import react-native-tts.'
            },
            {
              name: 'expo-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import expo-camera.'
            },
            {
              name: '@react-native-ml-kit/text-recognition',
              message: 'Architecture violation: Only src/modules/ReadTextModule.ts is permitted to import @react-native-ml-kit/text-recognition.'
            },
            {
              name: 'react-native-fast-tflite',
              message: 'Architecture violation: Only src/modules/ObstacleModule.ts and src/modules/currency/CurrencyClassifier.ts may import react-native-fast-tflite.'
            },
            {
              name: 'react-native-vision-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-vision-camera.'
            },
            {
              name: 'vision-camera-resize-plugin',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import vision-camera-resize-plugin.'
            },
            {
              name: 'react-native-worklets-core',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-worklets-core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/core/VoiceController.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx may import expo-camera.'
            },
            {
              name: '@react-native-ml-kit/text-recognition',
              message: 'Architecture violation: Only src/modules/ReadTextModule.ts may import @react-native-ml-kit/text-recognition.'
            },
            {
              name: 'react-native-fast-tflite',
              message: 'Architecture violation: Only src/modules/ObstacleModule.ts and src/modules/currency/CurrencyClassifier.ts may import react-native-fast-tflite.'
            },
            {
              name: 'react-native-vision-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-vision-camera.'
            },
            {
              name: 'vision-camera-resize-plugin',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import vision-camera-resize-plugin.'
            },
            {
              name: 'react-native-worklets-core',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-worklets-core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/core/CameraService.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-speech-recognition',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import expo-speech-recognition.'
            },
            {
              name: 'react-native-tts',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import react-native-tts.'
            },
            {
              name: '@react-native-ml-kit/text-recognition',
              message: 'Architecture violation: Only src/modules/ReadTextModule.ts may import @react-native-ml-kit/text-recognition.'
            },
            {
              name: 'react-native-fast-tflite',
              message: 'Architecture violation: Only src/modules/ObstacleModule.ts and src/modules/currency/CurrencyClassifier.ts may import react-native-fast-tflite.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/modules/ReadTextModule.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-speech-recognition',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import expo-speech-recognition.'
            },
            {
              name: 'react-native-tts',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import react-native-tts.'
            },
            {
              name: 'expo-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx may import expo-camera.'
            },
            {
              name: 'react-native-fast-tflite',
              message: 'Architecture violation: Only src/modules/ObstacleModule.ts and src/modules/currency/CurrencyClassifier.ts may import react-native-fast-tflite.'
            },
            {
              name: 'react-native-vision-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-vision-camera.'
            },
            {
              name: 'vision-camera-resize-plugin',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import vision-camera-resize-plugin.'
            },
            {
              name: 'react-native-worklets-core',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-worklets-core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/modules/CurrencyModule.ts', 'src/modules/currency/CurrencyClassifier.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-speech-recognition',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import expo-speech-recognition.'
            },
            {
              name: 'react-native-tts',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import react-native-tts.'
            },
            {
              name: 'expo-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx may import expo-camera.'
            },
            {
              name: '@react-native-ml-kit/text-recognition',
              message: 'Architecture violation: Only src/modules/ReadTextModule.ts may import @react-native-ml-kit/text-recognition.'
            },
            {
              name: 'react-native-vision-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-vision-camera.'
            },
            {
              name: 'vision-camera-resize-plugin',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import vision-camera-resize-plugin.'
            },
            {
              name: 'react-native-worklets-core',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-worklets-core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/modules/ObstacleModule.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'expo-speech-recognition',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import expo-speech-recognition.'
            },
            {
              name: 'react-native-tts',
              message: 'Architecture violation: Only src/core/VoiceController.ts may import react-native-tts.'
            },
            {
              name: 'expo-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx may import expo-camera.'
            },
            {
              name: '@react-native-ml-kit/text-recognition',
              message: 'Architecture violation: Only src/modules/ReadTextModule.ts may import @react-native-ml-kit/text-recognition.'
            },
            {
              name: 'react-native-vision-camera',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-vision-camera.'
            },
            {
              name: 'vision-camera-resize-plugin',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import vision-camera-resize-plugin.'
            },
            {
              name: 'react-native-worklets-core',
              message: 'Architecture violation: Only src/core/CameraService.tsx is permitted to import react-native-worklets-core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['__tests__/**/*.ts'],
    rules: {
      'no-restricted-imports': 'off'
    }
  }
);
