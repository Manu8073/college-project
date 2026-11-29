import { LANE_BLOCKED_THRESHOLD, WALK_THROTTLE_MS } from './obstacleConstants';
import type { ObstacleDetection } from './obstacleUtils';

export { WALK_THROTTLE_MS };

export type LaneId = 'left' | 'centre' | 'right';
export type LaneArrow = 'left' | 'up' | 'right' | 'stop';

export interface LaneScores {
  left: number;
  centre: number;
  right: number;
}

export interface LaneGuidanceResult {
  scores: LaneScores;
  suggestedLane: LaneId | null;
  arrow: LaneArrow;
  guidance: string | null;
  isStop: boolean;
}

/**
 * Compute blockage scores [0..1] for left, centre, and right lanes
 * across the lower two-thirds of the frame from hazard & large-object boxes.
 */
export function computeLaneScores(
  detections: ObstacleDetection[],
  frameWidth: number,
  frameHeight: number
): LaneScores {
  if (frameWidth <= 0 || frameHeight <= 0) {
    return { left: 0, centre: 0, right: 0 };
  }

  const lowerTop = frameHeight / 3;
  const laneW = frameWidth / 3;
  const lanes: Array<{ id: LaneId; x1: number; x2: number }> = [
    { id: 'left', x1: 0, x2: laneW },
    { id: 'centre', x1: laneW, x2: laneW * 2 },
    { id: 'right', x1: laneW * 2, x2: frameWidth },
  ];

  const scores: LaneScores = { left: 0, centre: 0, right: 0 };

  for (const det of detections) {
    // Consider hazards and large objects (ignore small everyday items like cup/key/phone)
    const isRelevant = det.group === 'hazard' || det.heightRatio >= 0.35;
    if (!isRelevant) continue;

    // Must overlap the lower two-thirds of the frame
    const oy1 = Math.max(det.box.y1, lowerTop);
    const oy2 = Math.min(det.box.y2, frameHeight);
    if (oy2 <= oy1) continue;

    // Distance weight from bottom edge + height
    const bottomRatio = Math.min(1, Math.max(0, det.box.y2 / frameHeight));
    const distWeight =
      det.distance === 'very close' || bottomRatio >= 0.85
        ? 1.0
        : det.distance === 'close' || bottomRatio >= 0.6
          ? 0.7
          : 0.4;

    for (const lane of lanes) {
      const ix1 = Math.max(det.box.x1, lane.x1);
      const ix2 = Math.min(det.box.x2, lane.x2);
      if (ix2 <= ix1) continue;
      const laneOverlap = (ix2 - ix1) / laneW;
      const blockage = Math.min(1, laneOverlap * distWeight * 1.2);
      if (blockage > scores[lane.id]) {
        scores[lane.id] = blockage;
      }
    }
  }

  return scores;
}

/**
 * Stateful 3-lane walking guidance evaluator:
 * - Requires 3 consecutive clear frames before saying "Path looks clear ahead"
 * - Below 2 FPS says "Scanning is slow, walk very slowly" and never says clear
 * - Throttled to once per 3s unless state changes
 * - Uses only allowed wording (never "safe" or "clear of everything")
 */
export class LaneGuidanceTracker {
  private consecutiveClear = 0;
  private lastSpokenAt = 0;
  private lastGuidance = '';

  public reset(): void {
    this.consecutiveClear = 0;
    this.lastSpokenAt = 0;
    this.lastGuidance = '';
  }

  public evaluate(
    detections: ObstacleDetection[],
    frameWidth: number,
    frameHeight: number,
    fps: number,
    now: number
  ): LaneGuidanceResult {
    const scores = computeLaneScores(detections, frameWidth, frameHeight);

    let candidate: string | null = null;
    let suggestedLane: LaneId | null = null;
    let arrow: LaneArrow = 'up';
    let isStop = false;

    if (fps > 0 && fps < 2) {
      this.consecutiveClear = 0;
      candidate = 'Scanning is slow, walk very slowly';
      arrow = 'stop';
    } else {
      const leftBlocked = scores.left >= LANE_BLOCKED_THRESHOLD;
      const centreBlocked = scores.centre >= LANE_BLOCKED_THRESHOLD;
      const rightBlocked = scores.right >= LANE_BLOCKED_THRESHOLD;

      if (leftBlocked && centreBlocked && rightBlocked) {
        this.consecutiveClear = 0;
        candidate = 'Blocked ahead, stop';
        arrow = 'stop';
        isStop = true;
      } else if (centreBlocked) {
        this.consecutiveClear = 0;
        if (!leftBlocked && !rightBlocked) {
          suggestedLane = scores.left <= scores.right ? 'left' : 'right';
          arrow = suggestedLane;
          candidate =
            suggestedLane === 'left'
              ? 'Path looks clearer on the left'
              : 'Path looks clearer on the right';
        } else if (!leftBlocked) {
          suggestedLane = 'left';
          arrow = 'left';
          candidate = 'Path looks clearer on the left';
        } else if (!rightBlocked) {
          suggestedLane = 'right';
          arrow = 'right';
          candidate = 'Path looks clearer on the right';
        } else {
          candidate = 'Blocked ahead, stop';
          arrow = 'stop';
          isStop = true;
        }
      } else if (leftBlocked && rightBlocked) {
        this.consecutiveClear = 0;
        suggestedLane = 'centre';
        arrow = 'up';
        candidate = 'Obstacles on both sides, slow down';
      } else {
        this.consecutiveClear += 1;
        suggestedLane = 'centre';
        arrow = 'up';
        if (this.consecutiveClear >= 3) {
          candidate = 'Path looks clear ahead';
        }
      }
    }

    let guidance: string | null = null;
    if (candidate) {
      const stateChanged = candidate !== this.lastGuidance;
      const throttleOk = this.lastSpokenAt === 0 || now - this.lastSpokenAt >= WALK_THROTTLE_MS;
      if (stateChanged || throttleOk) {
        guidance = candidate;
        this.lastGuidance = candidate;
        this.lastSpokenAt = now;
      }
    }

    return { scores, suggestedLane, arrow, guidance, isStop };
  }
}
