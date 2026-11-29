import { NativeModules } from 'react-native';

/**
 * Wrapper around Android's native TextToSpeech engine (OfflineTtsModule).
 * Works offline once an English TTS voice is installed on the Android device.
 */
class TtsServiceImpl {
  async stop(): Promise<void> {
    try {
      await NativeModules.OfflineTts?.stop();
    } catch {
      // Ignore stop errors
    }
  }

  async speakAndWait(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    try {
      await NativeModules.OfflineTts?.speak(trimmed);
    } catch {
      // Non-fatal fallback
    }
  }
}

export const TtsService = new TtsServiceImpl();
