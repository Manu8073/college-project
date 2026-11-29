import { Vibration } from 'react-native';
import type { RouteStep } from '../../types/navigation.types';

/**
 * Distinct tactile vibration patterns for blind pedestrian navigation.
 * Uses Android's VIBRATE permission (already declared in AndroidManifest.xml).
 */
export const HapticFeedbackService = {
  turnLeft(): void {
    // Two crisp pulses = turn left
    Vibration.vibrate([0, 120, 80, 120]);
  },

  turnRight(): void {
    // Single firm pulse = turn right
    Vibration.vibrate([0, 280]);
  },

  straight(): void {
    // Short light tap = continue straight
    Vibration.vibrate([0, 80]);
  },

  obstacle(): void {
    // Urgent triple pulse = obstacle ahead
    Vibration.vibrate([0, 180, 60, 180, 60, 180]);
  },

  rerouting(): void {
    // Short-long alert = recalculating route
    Vibration.vibrate([0, 100, 100, 300]);
  },

  arrived(): void {
    // Celebratory triple-long pattern = destination reached
    Vibration.vibrate([0, 200, 100, 200, 100, 450]);
  },

  poorGps(): void {
    // Two slow pulses = weak or lost GPS signal
    Vibration.vibrate([0, 400, 150, 400]);
  },

  vibrateForManeuver(maneuverType: RouteStep['maneuverType']): void {
    switch (maneuverType) {
      case 'left':
      case 'slight_left':
        this.turnLeft();
        break;
      case 'right':
      case 'slight_right':
        this.turnRight();
        break;
      case 'arrive':
        this.arrived();
        break;
      case 'straight':
      default:
        this.straight();
        break;
    }
  },

  cancel(): void {
    Vibration.cancel();
  },
};

