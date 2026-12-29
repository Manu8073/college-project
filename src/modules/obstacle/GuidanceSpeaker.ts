import { computeLaneScores, type LaneScores } from './laneGuidance';
import {
  ADVICE_FLIP_FRAMES,
  CLEAR_LANE_SCORE_MAX,
  CLEAR_REPEAT_MS,
  CRITICAL_THROTTLE_MS,
  DUPLICATE_SUPPRESS_MS,
  LANE_ADVICE_MARGIN,
  LANE_BLOCKED_THRESHOLD,
  LARGE_ANY_BOX_AREA_RATIO,
  OPPOSITE_ADVICE_COOLDOWN_MS,
  WALK_THROTTLE_MS,
  WIDE_BOX_AHEAD_RATIO,
} from './obstacleConstants';
import type { ObstacleDetection, ObstacleDirection, ObstacleDistance } from './obstacleUtils';

const NAV_ALLOWED_LABELS = new Set([
  'person',
  'chair',
  'table',
  'dining table',
  'desk',
  'couch',
  'sofa',
  'bed',
  'cupboard',
  'cabinet',
  'wardrobe',
  'bucket',
  'car',
  'bike',
  'bicycle',
  'motorcycle',
  'motorbike',
  'bus',
  'truck',
  'auto',
  'animal',
  'dog',
  'cat',
  'cow',
  'horse',
  'pole',
  'post',
  'stairs',
  'staircase',
  'bench',
  'potted plant',
  'door',
]);

export function isNavigationHazard(det: ObstacleDetection): boolean {
  if (det.group === 'hazard') return true;
  const label = det.friendlyName.toLowerCase();
  if (NAV_ALLOWED_LABELS.has(label)) return true;
  return /\b(person|chair|table|cupboard|bucket|car|bike|bicycle|motor|animal|dog|cat|cow|pole|stair)\b/.test(
    label
  );
}

function isPersonOrVehicleAhead(
  det: ObstacleDetection | null,
  dir: ObstacleDirection | null
): boolean {
  if (!det || dir !== 'ahead') return false;
  return /\b(person|car|suv|van|truck|bus|motorcycle|motorbike|bicycle|bike|auto|rickshaw|ambulance|tricycle)\b/i.test(
    det.friendlyName
  );
}

function effectiveDirection(det: ObstacleDetection, frameWidth: number): ObstacleDirection {
  if (frameWidth > 0) {
    const widthRatio = Math.max(0, det.box.x2 - det.box.x1) / frameWidth;
    if (widthRatio > WIDE_BOX_AHEAD_RATIO) return 'ahead';
  }
  return det.direction;
}

function distanceRank(d: ObstacleDistance): number {
  return d === 'very close' ? 3 : d === 'close' ? 2 : 1;
}

function capitalizeFirst(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatWhere(dir: ObstacleDirection): string {
  return dir === 'ahead' ? 'ahead' : `on your ${dir}`;
}

export interface GuidanceOutput {
  sentence: string | null;
  scores: LaneScores;
  isStop: boolean;
  hasPersonOrAnimal: boolean;
  primaryDistance: ObstacleDistance | null;
  primaryDirection: ObstacleDirection | null;
  /** Call this after the sentence is actually spoken to persist throttle/advice state.
   *  If the sentence is dropped (e.g. stale), do NOT call commit(). */
  commit: (now: number) => void;
}

/**
 * Pure stateful guidance sentence builder shared by Navigation and Detect.
 */
export class GuidanceSpeaker {
  private consecutiveClear = 0;
  private lastSpokenAt = 0;
  private lastCriticalSpokenAt = 0;
  private lastClearSpokenAt = 0;
  private lastSentence = '';
  private lastSentenceAt = 0;
  private lastStateKey = '';

  // J1 stability: candidate must repeat 2 consecutive frames
  private pendingStabilityKey = '';
  private pendingStabilityCount = 0;

  // J1 advice-side hysteresis
  private committedAdviceSide: 'left' | 'right' | null = null;
  private lastAdviceSideAt = 0;
  private pendingFlipSide: 'left' | 'right' | null = null;
  private pendingFlipFrames = 0;
  private lastSpokenWasPersonOrVehicleAhead = false;

  public reset(): void {
    this.consecutiveClear = 0;
    this.lastSpokenAt = 0;
    this.lastCriticalSpokenAt = 0;
    this.lastClearSpokenAt = 0;
    this.lastSentence = '';
    this.lastSentenceAt = 0;
    this.lastStateKey = '';
    this.pendingStabilityKey = '';
    this.pendingStabilityCount = 0;
    this.committedAdviceSide = null;
    this.lastAdviceSideAt = 0;
    this.pendingFlipSide = null;
    this.pendingFlipFrames = 0;
    this.lastSpokenWasPersonOrVehicleAhead = false;
  }

  /**
   * Pick a clearer side ('left' | 'right' | null) respecting:
   * - J3: clearer lane must be < 0.35 AND better than worst lane by >= 0.25
   * - J1: advice side only flips if other lane is better by >= 0.25 for 3 frames
   *       AND no opposite advice was spoken within 6s
   */
  private resolveAdviceSide(
    preferred: 'left' | 'right',
    scores: LaneScores,
    worstScore: number,
    now: number
  ): { side: 'left' | 'right' | null; flipped: boolean } {
    const isEligible = (s: 'left' | 'right') =>
      scores[s] < LANE_BLOCKED_THRESHOLD && worstScore - scores[s] >= LANE_ADVICE_MARGIN;

    const preferredOk = isEligible(preferred);

    if (this.committedAdviceSide === null) {
      this.pendingFlipSide = null;
      this.pendingFlipFrames = 0;
      return { side: preferredOk ? preferred : null, flipped: false };
    }

    if (preferred === this.committedAdviceSide) {
      this.pendingFlipSide = null;
      this.pendingFlipFrames = 0;
      return { side: preferredOk ? preferred : null, flipped: false };
    }

    // Opposite side preferred
    const marginOverCommitted = scores[this.committedAdviceSide] - scores[preferred];
    if (preferredOk && marginOverCommitted >= LANE_ADVICE_MARGIN) {
      if (this.pendingFlipSide === preferred) {
        this.pendingFlipFrames += 1;
      } else {
        this.pendingFlipSide = preferred;
        this.pendingFlipFrames = 1;
      }
      const cooldownOk =
        this.lastAdviceSideAt === 0 || now - this.lastAdviceSideAt >= OPPOSITE_ADVICE_COOLDOWN_MS;
      if (this.pendingFlipFrames >= ADVICE_FLIP_FRAMES && cooldownOk) {
        return { side: preferred, flipped: true };
      }
    } else {
      this.pendingFlipSide = null;
      this.pendingFlipFrames = 0;
    }

    // Hold committed side if it is still clear and valid; never emit opposite before hysteresis+6s
    if (isEligible(this.committedAdviceSide)) {
      return { side: this.committedAdviceSide, flipped: false };
    }
    return { side: null, flipped: false };
  }

  public evaluate(
    detections: ObstacleDetection[],
    frameWidth: number,
    frameHeight: number,
    fps: number,
    now: number
  ): GuidanceOutput {
    const hazards = detections
      .filter(isNavigationHazard)
      .sort((a, b) => {
        const dr = distanceRank(b.distance) - distanceRank(a.distance);
        if (dr !== 0) return dr;
        return b.heightRatio - a.heightRatio;
      });

    const scores = computeLaneScores(hazards, frameWidth, frameHeight);
    const leftBlocked = scores.left >= LANE_BLOCKED_THRESHOLD;
    const centreBlocked = scores.centre >= LANE_BLOCKED_THRESHOLD;
    const rightBlocked = scores.right >= LANE_BLOCKED_THRESHOLD;
    const worstScore = Math.max(scores.left, scores.centre, scores.right);

    const topTwo = hazards.slice(0, 2);
    const primary = topTwo[0] ?? null;
    const hasPersonOrAnimal = hazards.some((d) =>
      /\b(person|dog|cat|cow|horse|animal)\b/i.test(d.friendlyName)
    );

    const frameArea = frameWidth > 0 && frameHeight > 0 ? frameWidth * frameHeight : 0;
    const laneArea = frameArea > 0 ? frameArea / 3 : 0;
    const laneThirdW = frameWidth / 3;
    const hasLargeAnyBox =
      frameArea > 0 &&
      detections.some((d) => {
        const bw = Math.max(0, d.box.x2 - d.box.x1);
        const bh = Math.max(0, d.box.y2 - d.box.y1);
        const area = bw * bh;
        if (area / frameArea > LARGE_ANY_BOX_AREA_RATIO) {
          return true;
        }
        // Check >35% coverage of any single lane (left, centre, right)
        for (let laneIdx = 0; laneIdx < 3; laneIdx++) {
          const lx1 = laneIdx * laneThirdW;
          const lx2 = (laneIdx + 1) * laneThirdW;
          const overlapW = Math.max(0, Math.min(d.box.x2, lx2) - Math.max(d.box.x1, lx1));
          if ((overlapW * bh) / laneArea > LARGE_ANY_BOX_AREA_RATIO) {
            return true;
          }
        }
        return false;
      });

    let candidate: string | null = null;
    let isStop = false;
    let isClearMsg = false;
    let stateKey = '';
    let spokenDirection: ObstacleDirection | null = null;
    const spokenDistance: ObstacleDistance | null = primary?.distance ?? null;
    let chosenAdviceSide: 'left' | 'right' | null = null;

    if (fps > 0 && fps < 2) {
      this.consecutiveClear = 0;
      candidate = 'Scanning is slow. Walk very slowly.';
      stateKey = 'slow_fps';
    } else if (leftBlocked && centreBlocked && rightBlocked) {
      this.consecutiveClear = 0;
      const obj = primary ? capitalizeFirst(primary.friendlyName) : 'Obstacle';
      const dist = primary?.distance ?? 'close';
      const lessBlockedSide: 'Left' | 'Right' = scores.left <= scores.right ? 'Left' : 'Right';
      if (dist === 'very close') {
        isStop = true;
        spokenDirection = 'ahead';
        candidate = `${obj} ahead, very close. Stop. ${lessBlockedSide} looks clearer.`;
      } else {
        spokenDirection = 'ahead';
        candidate = 'Obstacles on both sides. Slow down.';
      }
      stateKey = `all_blocked:${obj}:${dist}`;
    } else if (centreBlocked && primary && primary.distance === 'very close') {
      this.consecutiveClear = 0;
      isStop = true;
      const obj = capitalizeFirst(primary.friendlyName);
      const preferred: 'left' | 'right' = scores.left <= scores.right ? 'left' : 'right';
      const advice = this.resolveAdviceSide(preferred, scores, worstScore, now);
      const sideLabel = capitalizeFirst(advice.side ?? preferred);
      chosenAdviceSide = advice.side;
      spokenDirection = 'ahead';
      candidate = `${obj} ahead, very close. Stop. ${sideLabel} looks clearer.`;
      stateKey = `very_close:${obj}:ahead:${advice.side ?? preferred}`;
    } else if (leftBlocked && rightBlocked && !centreBlocked) {
      this.consecutiveClear = 0;
      candidate = 'Obstacles on both sides. Slow down.';
      stateKey = 'both_sides';
    } else if (topTwo.length >= 2 && (centreBlocked || leftBlocked || rightBlocked)) {
      this.consecutiveClear = 0;
      const first = topTwo[0];
      const second = topTwo[1];
      const firstDir = effectiveDirection(first, frameWidth);
      const secondDir = effectiveDirection(second, frameWidth);
      const preferred: 'left' | 'right' = scores.left <= scores.right ? 'left' : 'right';
      const advice = this.resolveAdviceSide(preferred, scores, worstScore, now);
      chosenAdviceSide = advice.side;
      spokenDirection = firstDir;
      if (advice.side) {
        candidate = `${capitalizeFirst(first.friendlyName)} ${formatWhere(firstDir)}. ${capitalizeFirst(second.friendlyName)} ${formatWhere(secondDir)}. Move ${advice.side} slowly.`;
      } else {
        candidate = `${capitalizeFirst(first.friendlyName)} ${formatWhere(firstDir)}. ${capitalizeFirst(second.friendlyName)} ${formatWhere(secondDir)}. Slow down.`;
      }
      stateKey = `two:${first.friendlyName}:${firstDir}:${second.friendlyName}:${secondDir}:${advice.side ?? 'none'}`;
    } else if (primary && (leftBlocked || centreBlocked || rightBlocked)) {
      this.consecutiveClear = 0;
      const obj = capitalizeFirst(primary.friendlyName);
      const pDir = effectiveDirection(primary, frameWidth);
      const preferred: 'left' | 'right' =
        pDir === 'left'
          ? 'right'
          : pDir === 'right'
            ? 'left'
            : scores.left <= scores.right
              ? 'left'
              : 'right';
      const advice = this.resolveAdviceSide(preferred, scores, worstScore, now);
      chosenAdviceSide = advice.side;
      if (primary.distance === 'very close') {
        isStop = true;
        spokenDirection = 'ahead';
        const sideLabel = capitalizeFirst(advice.side ?? preferred);
        candidate = `${obj} ahead, very close. Stop. ${sideLabel} looks clearer.`;
      } else if (advice.side) {
        spokenDirection = pDir;
        candidate = `${obj} ${formatWhere(pDir)}, ${primary.distance}. Path looks clear on your ${advice.side}.`;
      } else {
        spokenDirection = 'ahead';
        candidate = 'Obstacles on both sides. Slow down.';
      }
      stateKey = `one:${obj}:${spokenDirection}:${primary.distance}:${advice.side ?? 'none'}`;
    } else if (hasLargeAnyBox) {
      // Treat any large box (>35% of frame or lane) as blocking: never say clear ahead; say nothing if unsure
      this.consecutiveClear = 0;
      candidate = null;
      stateKey = '';
    } else if (
      scores.left < CLEAR_LANE_SCORE_MAX &&
      scores.centre < CLEAR_LANE_SCORE_MAX &&
      scores.right < CLEAR_LANE_SCORE_MAX
    ) {
      this.consecutiveClear += 1;
      if (this.consecutiveClear >= 3) {
        isClearMsg = true;
        candidate = 'Path looks clear ahead.';
        stateKey = 'clear';
      }
    } else {
      this.consecutiveClear = 0;
    }

    // J1: track 2-consecutive-frame stability for candidate
    if (stateKey) {
      if (stateKey === this.pendingStabilityKey) {
        this.pendingStabilityCount += 1;
      } else {
        this.pendingStabilityKey = stateKey;
        this.pendingStabilityCount = 1;
      }
    } else {
      this.pendingStabilityKey = '';
      this.pendingStabilityCount = 0;
    }

    let sentence: string | null = null;
    let commitFn: (commitNow: number) => void = () => {};

    const isStable = isClearMsg || this.pendingStabilityCount >= 2;
    const newPersonOrVehAhead =
      isPersonOrVehicleAhead(primary, spokenDirection) && !this.lastSpokenWasPersonOrVehicleAhead;
    const isCriticalEscalation =
      isStop || spokenDistance === 'very close' || newPersonOrVehAhead;

    if (candidate && isStable) {
      const isDuplicateWithin6s =
        candidate === this.lastSentence && now - this.lastSentenceAt < DUPLICATE_SUPPRESS_MS;

      if (isClearMsg) {
        const clearOk =
          this.lastClearSpokenAt === 0 || now - this.lastClearSpokenAt >= CLEAR_REPEAT_MS;
        const normalCooldownOk =
          this.lastSpokenAt === 0 || now - this.lastSpokenAt >= WALK_THROTTLE_MS;
        if (clearOk && !isDuplicateWithin6s && normalCooldownOk) {
          sentence = candidate;
        }
      } else if (isCriticalEscalation) {
        const criticalCooldownOk =
          this.lastCriticalSpokenAt === 0 || now - this.lastCriticalSpokenAt >= CRITICAL_THROTTLE_MS;
        if (!isDuplicateWithin6s && criticalCooldownOk) {
          sentence = candidate;
        }
      } else {
        const normalCooldownOk =
          this.lastSpokenAt === 0 || now - this.lastSpokenAt >= WALK_THROTTLE_MS;
        if (!isDuplicateWithin6s && normalCooldownOk) {
          sentence = candidate;
        }
      }

      if (sentence) {
        const capturedSentence = sentence;
        const capturedStateKey = stateKey;
        const capturedIsClearMsg = isClearMsg;
        const capturedIsCritical = isCriticalEscalation;
        const capturedAdviceSide = chosenAdviceSide;
        const capturedPersonVehAhead = isPersonOrVehicleAhead(primary, spokenDirection);
        commitFn = (commitNow: number) => {
          this.lastSpokenAt = commitNow;
          if (capturedIsCritical) {
            this.lastCriticalSpokenAt = commitNow;
          }
          this.lastSentence = capturedSentence;
          this.lastSentenceAt = commitNow;
          this.lastStateKey = capturedStateKey;
          if (capturedIsClearMsg) {
            this.lastClearSpokenAt = commitNow;
          }
          if (capturedAdviceSide !== null) {
            this.committedAdviceSide = capturedAdviceSide;
            this.lastAdviceSideAt = commitNow;
            this.pendingFlipSide = null;
            this.pendingFlipFrames = 0;
          }
          this.lastSpokenWasPersonOrVehicleAhead = capturedPersonVehAhead;
        };
      }
    }

    return {
      sentence,
      scores,
      isStop,
      hasPersonOrAnimal,
      primaryDistance: spokenDistance,
      primaryDirection: spokenDirection,
      commit: commitFn,
    };
  }
}
