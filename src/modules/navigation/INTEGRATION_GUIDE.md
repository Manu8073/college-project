# BlindAssistNav — Navigation Module Integration Guide

Embeddable React Native Android navigation module for visually impaired users, built with:
- **Offline Karwar map & A* pedestrian routing** (OSM / MapLibre) with automatic online OSRM fallback outside Karwar
- **Online Speech-to-Text** (`OnlineSttModule.kt`) for accurate destination & command recognition + **Offline Text-to-Speech** (`OfflineTtsModule.kt`)
- **On-device TFLite obstacle detection** (`FloatingCameraPreview` with `efficientdet_lite0.tflite`)
- **Tactile vibration patterns** (`HapticFeedbackService`), **poor-GPS protection**, **auto-rerouting**, and **arrival completion** (`RouteTracker`)

---

## 1. Entry Point & Props

Import `NavigationScreen` and types from `src/navigation-module`:

```tsx
import {
  NavigationScreen,
  type NavigationCompletionResult,
  type SosServiceInterface,
  type VoiceHandoffPayload,
} from './src/navigation-module';
```

### Required Props
- `sosService: SosServiceInterface` — shared emergency SOS handler (`triggerSos(currentLocation)`).
- `onNavigationEnd: (result: NavigationCompletionResult) => void` — called when navigation ends (`'arrived' | 'user_stopped' | 'cancelled' | 'error'`).

### Optional Props
- `voiceHandoff?: VoiceHandoffPayload` — `{ triggeredByCommand: string; initialDestinationQuery?: string }`. When `initialDestinationQuery` is provided, the module searches immediately and asks the user for voice confirmation before starting.
- `renderGlobalSosButton?: () => ReactNode` — optional custom SOS button rendered inside `SharedSosSlot`.
- `onStatusChange?: (status: NavigationStatus) => void` — observes live navigation state changes.

---

## 2. Required Native Setup in Host App

1. **Android Permissions** (`android/app/src/main/AndroidManifest.xml`):
   - `INTERNET`, `ACCESS_NETWORK_STATE`
   - `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`
   - `CAMERA`, `RECORD_AUDIO`, `VIBRATE`
   - `<queries>` entry for `android.speech.RecognitionService`
2. **Native Modules** (`android/app/src/main/java/com/blindassistnav/`):
   - `OfflineTtsModule.kt` / `OfflineTtsPackage.kt`
   - `OnlineSttModule.kt` / `OnlineSttPackage.kt`
3. **16 KB Page Size Support** (`android/build.gradle` & `android/app/build.gradle`):
   - `ndkVersion = "28.2.13676358"`
   - `packaging { jniLibs { useLegacyPackaging = false } }`
4. **Bundler Config**:
   - `babel.config.js`: includes `'react-native-worklets-core/plugin'`
   - `metro.config.js`: includes `'tflite'` in `resolver.assetExts`
   - Model asset: `assets/models/efficientdet_lite0.tflite`

---

## 3. Verification Commands

```bash
# TypeScript check
npx tsc --noEmit

# Unit tests (geoUtils, RouteTracker, ObstacleAlertManager, VoiceCommandParser)
npx jest __tests__/navigationSafety.test.ts

# Standalone Release APK (bundles JS + TFLite model, no Metro required)
cd android && ./gradlew assembleRelease
```

