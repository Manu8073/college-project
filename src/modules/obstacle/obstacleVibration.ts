import { Vibration } from 'react-native';
import { getAppSettings } from '../../core/AppSettings';
import type { GuidanceOutput } from './GuidanceSpeaker';

export type VibrationPattern = number | number[];

export interface VibrationDecision {
  pattern: VibrationPattern | null;
  reason: string;
}

/**
 * Select the tactile vibration pattern for a guidance output.
 * - Long buzz (400ms) for stop / very close
 * - Single pulse (60ms) for left
 * - Two pulses ([0, 60, 70, 60]) for right
 * - Fast pulses ([0, 45, 50, 45]) for close (ahead)
 * - Short pulse (40ms) for far (ahead)
 */
export function selectGuidanceVibration(
  guide: Pick<GuidanceOutput, 'isStop' | 'primaryDirection' | 'primaryDistance'>
): VibrationDecision {
  if (guide.isStop || guide.primaryDistance === 'very close') {
    return { pattern: 400, reason: 'stop_or_very_close' };
  }
  if (guide.primaryDirection === 'left') {
    return { pattern: 60, reason: 'left' };
  }
  if (guide.primaryDirection === 'right') {
    return { pattern: [0, 60, 70, 60], reason: 'right' };
  }
  if (guide.primaryDistance === 'close') {
    return { pattern: [0, 45, 50, 45], reason: 'close' };
  }
  if (guide.primaryDistance === 'far') {
    return { pattern: 40, reason: 'far' };
  }
  return { pattern: null, reason: 'none' };
}

/**
 * Shared vibration helper for both Navigation and Detect obstacle guidance.
 * Respects the user's Vibration setting and logs `[VIB]` pattern and reason.
 */
export function vibrateForGuidance(
  guide: Pick<GuidanceOutput, 'isStop' | 'primaryDirection' | 'primaryDistance'>,
  isVibrationEnabled: () => boolean = () => getAppSettings().vibrationEnabled
): VibrationDecision {
  const decision = selectGuidanceVibration(guide);
  if (decision.pattern === null) {
    return decision;
  }
  if (!isVibrationEnabled()) {
    console.log(`[VIB] skipped pattern=${JSON.stringify(decision.pattern)} reason=setting_off`);
    return { pattern: null, reason: 'setting_off' };
  }
  Vibration.vibrate(decision.pattern);
  console.log(`[VIB] pattern=${JSON.stringify(decision.pattern)} reason=${decision.reason}`);
  return decision;
}
