# Netra AI

Voice-first assistive Android application built with React Native (Expo) and an optional Node.js/Express backend proxy for online Gemini Q&A and weather queries.

## Features
- **Obstacle Detection:** Real-time on-device object detection (`react-native-fast-tflite` + VisionCamera frame processor) with prioritized speech and haptic alerts.
- **Read Text (OCR):** On-device text recognition (`@react-native-ml-kit/text-recognition`).
- **Currency Recognition:** On-device Indian currency note classification.
- **Navigation:** Turn-by-turn walking navigation (`@maplibre/maplibre-react-native`) with voice confirmation, place selection, and optional obstacle camera preview.
- **Online Questions (Gemini):** Optional consent-gated text and camera-scene Q&A proxied through `backend/` (`POST /api/ask`).
- **Emergency SOS:** 5-second countdown with voice or button trigger and cancel support.
- **Accessibility & Themes:** TalkBack-ready UI with Light, Dark, High-Contrast themes, and Reduce Motion support.

## Project Structure
- `App.tsx`, `src/` — React Native app source code
- `backend/` — Express proxy server for `/api/ask` and `/weather`
- `plugins/` — Expo config plugins for Android native permissions, CameraX, and navigation
- `assets/` — TFLite models and app assets
- `patches/` — `patch-package` patches applied automatically on `npm install`
- `__tests__/` — Jest unit and integration test suites

## Setup & Rebuild Instructions

### Prerequisites
- Node.js 18+ and npm
- Android Studio / Android SDK (for building the Android app)

### 1. Install App Dependencies
```bash
npm install
```
(`postinstall` automatically runs `patch-package` to apply patches in `patches/`.)

### 2. Configure & Run Backend (Optional, for Online Questions)
```bash
cd backend
npm install
cp .env.example .env
# Edit backend/.env and set GEMINI_API_KEY
npm run dev
```

### 3. Run Checks & Tests
```bash
npx tsc --noEmit
npm run lint
npm test
```

### 4. Generate Android Project & Build
The `android/` directory is generated from `app.json` and `plugins/` and is excluded from Git:
```bash
npx expo prebuild --platform android
npm run android
```
To build a release APK:
```bash
cd android && ./gradlew assembleRelease
```
