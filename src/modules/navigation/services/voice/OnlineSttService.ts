import NetInfo from '@react-native-community/netinfo';
import { NativeModules } from 'react-native';
import { SpeechQueueManager } from './SpeechQueueManager';

/**
 * Online English Speech-to-Text service backed by Android's native SpeechRecognizer.
 * Uses internet for accurate destination/command recognition while keeping all
 * routing, search, and navigation guidance 100% offline in Karwar.
 */
class OnlineSttServiceImpl {
  async isAvailable(): Promise<boolean> {
    try {
      return Boolean(await NativeModules.OnlineStt?.isAvailable());
    } catch {
      return false;
    }
  }

  /**
   * Waits for TTS to finish speaking (plus a brief echo guard), then listens
   * patiently for the user's English speech and returns candidate transcripts.
   */
  async listenCandidates(maxDurationMs = 10000): Promise<string[]> {
    const net = await NetInfo.fetch();
    if (!net.isConnected || net.isInternetReachable === false) {
      throw new Error(
        'Internet connection is required for voice recognition. You can still type a destination to navigate offline.',
      );
    }

    await SpeechQueueManager.waitUntilIdle();
    // Small buffer so the mic never captures trailing TTS speaker audio
    await new Promise<void>(resolve => setTimeout(() => resolve(), 250));

    const results: string[] = await NativeModules.OnlineStt.startListening(
      'en-IN',
      maxDurationMs,
    );

    return Array.isArray(results)
      ? results.map(r => r.trim()).filter(Boolean)
      : [];
  }

  async listenOnce(maxDurationMs = 10000): Promise<string> {
    const candidates = await this.listenCandidates(maxDurationMs);
    return candidates[0] ?? '';
  }

  stopListening(): void {
    try {
      NativeModules.OnlineStt?.stopListening();
    } catch {
      // Ignore
    }
  }

  cancelListening(): void {
    try {
      NativeModules.OnlineStt?.cancelListening();
    } catch {
      // Ignore
    }
  }
}

export const OnlineSttService = new OnlineSttServiceImpl();

