import { Vibration } from 'react-native';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer } from 'expo-audio';

const BEEP_DURATION_MS = 160;

/**
 * Play short earcon beep and trigger haptic pulse on user tap.
 * Waits for beep to finish and removes the player so audio focus is released.
 */
export async function playBeepAndHaptic(): Promise<void> {
  // 1. Immediate haptic feedback
  try {
    Vibration.vibrate(60);
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  } catch {
    // Non-fatal if haptics fail on device
  }

  // 2. Short audio earcon, then stop & release audio focus
  let localPlayer: ReturnType<typeof createAudioPlayer> | null = null;
  try {
    localPlayer = createAudioPlayer(require('../../assets/earcons/beep.wav'));
    localPlayer.play();
    await new Promise<void>((resolve) => setTimeout(resolve, BEEP_DURATION_MS));
  } catch {
    // Non-fatal if audio cue fails
  } finally {
    try {
      localPlayer?.pause();
      localPlayer?.remove();
    } catch {
      // ignore cleanup error
    }
  }
}
