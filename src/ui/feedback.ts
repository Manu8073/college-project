import { Vibration } from 'react-native';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer } from 'expo-audio';
import { getAppSettings } from '../core/AppSettings';

const BEEP_DURATION_MS = 160;
const NAV_CUE_DURATION_MS = 80;

/**
 * Play a short start cue (brief vibration + very short tone) for navigation voice answers.
 * Configurable via AppSettings.navStartCueEnabled (default ON).
 */
export async function playNavStartCue(): Promise<void> {
  const settings = getAppSettings();
  if (!settings.navStartCueEnabled) return;

  if (settings.vibrationEnabled) {
    try {
      Vibration.vibrate(40);
    } catch {
      // Non-fatal
    }
  }

  let localPlayer: ReturnType<typeof createAudioPlayer> | null = null;
  try {
    localPlayer = createAudioPlayer(require('../../assets/earcons/beep.wav'));
    localPlayer.play();
    await new Promise<void>((resolve) => setTimeout(resolve, NAV_CUE_DURATION_MS));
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
