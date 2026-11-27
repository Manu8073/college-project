# NETRA — Architecture Reference

> **Assistive app for blind users.** React Native + Expo (development build), TypeScript, Android-first.

---

## 1. Voice Pipeline — Single Owner Rule

```
┌──────────────────────────────────────────────────────────┐
│                    VoiceController                        │
│  ┌────────┐  ┌───────────┐  ┌────────────┐  ┌────────┐  │
│  │  IDLE  │→ │ LISTENING │→ │ PROCESSING │→ │SPEAKING│  │
│  └────────┘  └───────────┘  └────────────┘  └────────┘  │
│       ↑______________________________________________|    │
│                                                          │
│  Owns: expo-speech-recognition    (mic)                  │
│        react-native-tts           (TTS)                  │
│        SpeechArbiter              (priority queue)        │
└──────────────────────────────────────────────────────────┘
```

**Rule:** `VoiceController` (`src/core/VoiceController.ts`) is the **only** file allowed to import `expo-speech-recognition` or `react-native-tts`. Violation is a hard ESLint error enforced by `no-restricted-imports` (see `eslint.config.mjs`).

No feature module, no UI component, and no utility may import voice or TTS libraries directly.

---

## 2. State Machine

| State | Meaning | Transitions |
|---|---|---|
| `IDLE` | Waiting for activation | → LISTENING (button tap / wake word) |
| `LISTENING` | Mic open, VAD active | → PROCESSING (silence / button release) |
| `PROCESSING` | Running feature modules | → SPEAKING (result ready) |
| `SPEAKING` | TTS playing | → IDLE (utterance end) |

**Watchdog:** If the machine stays in LISTENING, PROCESSING, or SPEAKING for more than **10 seconds** without a valid transition, it forcibly resets to IDLE and speaks `"Something went wrong. Ready."`.

---

## 3. Feature Modules — Plugin Interface

```typescript
// src/core/FeatureModule.ts
export interface Frame {
  uri: string;         // local file path
  width: number;
  height: number;
  timestamp: number;
}

export interface SpeechMessage {
  text: string;
  priority: 'CRITICAL' | 'HIGH' | 'NORMAL';
  expiresAt?: number;  // ms since epoch — drop if past
}

export interface FeatureModule {
  id: string;
  intents: string[];   // matched against ASR transcript
  handle(ctx: {
    transcript: string;
    frame?: Frame;
    lang: string;
  }): Promise<SpeechMessage[]>;
}
```

### Registered Modules

| id | intents (examples) | Network | Model |
|---|---|---|---|
| `obstacle` | always-on, no trigger | ❌ never | TFLite on-device |
| `text` | "read", "what does it say" | ❌ ML Kit | ML Kit on-device |
| `currency` | "how much", "note", "money" | ❌ | TFLite on-device |
| `navigation` | "navigate", "directions", "where" | ✅ Routes proxy | Google Routes |
| `scene` | "describe", "what's around", "explain" | ✅ Gemini proxy | Gemini Flash |

**Rules:**
- Modules must **never** import `expo-speech-recognition`, `react-native-tts`, or touch the mic/TTS.
- Each module must set a timeout on every async operation and return a spoken fallback on failure.
- Low-confidence results (< threshold) must return: `"I'm not sure. Please try again."` — never guess.

---

## 4. SpeechArbiter — Priority Queue

```
Priority levels: CRITICAL (3) > HIGH (2) > NORMAL (1)

Rules:
  • Max queue depth: 2 messages (NORMAL dropped first when full)
  • Messages older than 8 s are discarded before dispatch
  • A CRITICAL or HIGH message interrupts any currently-playing NORMAL TTS
  • A CRITICAL message interrupts any TTS including HIGH
  • Queue is flushed on state → IDLE
```

Location: `src/core/SpeechArbiter.ts`

---

## 5. Obstacle Lane — On-Device (`ObstacleModule` + `CameraService`)

- Triggered by `detect_objects` (`ObstacleModule.ts`), running on-device with zero network/Gemini calls.
- Live frames are captured in `CameraService.tsx` via `react-native-vision-camera` + `vision-camera-resize-plugin` (`320x320`, RGB, `float32` `0..1`) + `react-native-worklets-core`, capped at 5 FPS and dropping frames while busy.
- `ObstacleModule.ts` owns `react-native-fast-tflite` (`assets/models/detector.tflite`, YOLO26n `[1, 3, 320, 320]` NCHW -> `[1, 300, 6]`), handles NHWC-to-NCHW conversion, maps boxes back to camera frame coordinates, filters to 34 obstacle classes at `>= 0.5` confidence, and applies speech rate-limiting (1 alert / 2s, closest ahead first, no repeat unless distance bucket changes, 60s auto-stop, `"stop"` releases camera).
- ESLint `no-restricted-imports` restricts `react-native-fast-tflite` to `src/modules/ObstacleModule.ts` and `src/modules/currency/CurrencyClassifier.ts`, and restricts `react-native-vision-camera`, `vision-camera-resize-plugin`, and `react-native-worklets-core` to `src/core/CameraService.tsx`.

---

## 6. Gemini — Proxy-Only, Rate-Limited

```
Client (app)  →  POST /api/scene  →  backend/Express  →  Gemini Flash API
                                          ↑ API key lives here, never in app
```

- Model: `gemini-2.0-flash` · `maxOutputTokens: 100`
- Response cache: 60 s per unique image hash
- Rate limit: configurable per-device token bucket in proxy
- Timeout: 15 s on client, 20 s on proxy
- On timeout/error → spoken fallback: `"I couldn't describe the scene. Please try again."`

---

## 7. Backend Proxy (`backend/`)

Small **Express** server. Never bundled into the app.

```
backend/
  src/
    index.ts          — Express entry point
    routes/
      scene.ts        — POST /api/scene  → Gemini Flash
      navigation.ts   — POST /api/navigate → Google Routes
    middleware/
      rateLimit.ts
      cache.ts
  .env.example        — GEMINI_API_KEY, GOOGLE_MAPS_KEY, PORT
```

---

## 8. Timeout & Fallback Contract

Every `FeatureModule.handle()` **must**:

1. Wrap async calls in `Promise.race([operation, timeout(X_MS)])`.
2. Catch all errors and return a `SpeechMessage[]` with a human-readable fallback.
3. Never throw — the VoiceController treats an unhandled rejection as a watchdog trigger.

Recommended timeouts:

| Module | Timeout |
|---|---|
| obstacle | 100 ms per frame |
| text | 3 s |
| currency | 3 s |
| navigation | 15 s |
| scene | 15 s |

---

## 9. Accessibility Requirements

| Requirement | Implementation |
|---|---|
| Giant mic button (≥ 120 dp) | `src/ui/MicButton.tsx` |
| Haptic feedback on press/release | `expo-haptics` |
| Earcons (audio cues) | Short `.mp3` via `expo-av` |
| TalkBack compatible | All interactive elements have `accessibilityLabel` + `accessibilityHint` |
| Screen-dark mode | `expo-keep-awake`, screen can stay black; audio-only mode |
| No visual dependence | Never rely on visual-only feedback |

---

## 10. Folder Layout

```
Netra Ai/
├── docs/
│   └── ARCHITECTURE.md         ← this file
├── src/
│   ├── core/
│   │   ├── VoiceController.ts  ← ONLY file that imports voice/TTS libs
│   │   ├── SpeechArbiter.ts
│   │   ├── FeatureModule.ts    ← interface definitions
│   │   ├── ModuleRegistry.ts
│   │   └── watchdog.ts
│   ├── modules/
│   │   ├── obstacle/
│   │   ├── text/
│   │   ├── currency/
│   │   ├── navigation/
│   │   └── scene/
│   └── ui/
│       ├── MicButton.tsx
│       ├── StatusOverlay.tsx
│       └── theme.ts
├── backend/
│   ├── src/
│   │   ├── index.ts
│   │   └── routes/
│   └── package.json
├── app/                        ← Expo Router entry
│   └── index.tsx
├── assets/
│   └── earcons/
├── __tests__/
├── app.json
├── eslint.config.js
├── tsconfig.json
└── jest.config.js
```

---

## 11. ESLint Enforcement

`eslint.config.mjs` contains `no-restricted-imports` rules that **error** on:
- Any file outside `src/core/VoiceController.ts` importing `expo-speech-recognition` or `react-native-tts`.
- Any file outside `src/core/CameraService.tsx` importing `expo-camera`.
- Any file outside `src/modules/ReadTextModule.ts` importing `@react-native-ml-kit/text-recognition`.
- Any file outside `src/modules/CurrencyModule.ts` and `src/modules/currency/CurrencyClassifier.ts` importing `react-native-fast-tflite`.

`CameraService` (`src/core/CameraService.tsx`) is the **only** owner of the camera (permission, capture, release). Feature modules never import the camera package directly.

---

## 12. Tech Stack

| Layer | Library |
|---|---|
| Framework | React Native + Expo (dev build) |
| Language | TypeScript (strict) |
| Camera | expo-camera (via CameraService) |
| ML inference | react-native-fast-tflite |
| Speech recognition | expo-speech-recognition |
| TTS | react-native-tts |
| OCR | @react-native-ml-kit/text-recognition |
| Location | expo-location |
| Haptics | expo-haptics |
| Keep awake | expo-keep-awake |
| State | zustand |
| Testing | jest + @testing-library/react-native |
| Backend | Express + TypeScript |

---

*All rules in this document are binding. Any deviation requires an explicit ADR (Architecture Decision Record) added to this file.*
