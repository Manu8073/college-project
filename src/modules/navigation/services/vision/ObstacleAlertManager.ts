import type {
  DetectedObstacle,
  ObstacleAlert,
} from '../../types/obstacle.types';

const CONFIDENCE_THRESHOLD = 0.48; // Reject low-confidence false positives (e.g. random bus/horse)
const MIN_BOX_HEIGHT_RATIO = 0.08; // Ignore tiny far-away background noise
const CONSECUTIVE_FRAMES_REQUIRED = 2; // Require 2 frames to prevent single-frame hallucinations
const CATEGORY_COOLDOWN_MS = 6000;
const FRAME_STALE_MS = 1500;

/**
 * Filters raw on-device AI detections using confidence thresholds, center-path
 * relevance, temporal consistency (2+ frames), and per-category cooldowns so
 * the user hears clear, non-repetitive obstacle warnings.
 */
export class ObstacleAlertManager {
  private consecutiveCounts = new Map<string, { count: number; lastSeen: number }>();
  private lastAlertedAt = new Map<string, number>();

  reset(): void {
    this.consecutiveCounts.clear();
    this.lastAlertedAt.clear();
  }

  evaluateDetections(
    detections: DetectedObstacle[],
    now = Date.now(),
  ): ObstacleAlert | null {
    // Prune stale temporal trackers
    for (const [label, entry] of this.consecutiveCounts.entries()) {
      if (now - entry.lastSeen > FRAME_STALE_MS) {
        this.consecutiveCounts.delete(label);
      }
    }

    const relevant = detections.filter(d => {
      if (d.confidence < CONFIDENCE_THRESHOLD) {
        return false;
      }
      const boxHeight = d.box.bottom - d.box.top;
      const boxWidth = d.box.right - d.box.left;
      const xCenter = (d.box.left + d.box.right) / 2;

      const inCenterPath = xCenter >= 0.1 && xCenter <= 0.9;
      const largeEnough = boxHeight >= MIN_BOX_HEIGHT_RATIO || boxWidth >= 0.18;
      return inCenterPath && largeEnough;
    });

    if (relevant.length === 0) {
      return null;
    }

    // Prioritize the largest (visually closest/most prominent) relevant obstacle
    relevant.sort((a, b) => {
      const areaA = (a.box.bottom - a.box.top) * (a.box.right - a.box.left);
      const areaB = (b.box.bottom - b.box.top) * (b.box.right - b.box.left);
      return areaB - areaA;
    });

    const seenInThisFrame = new Set<string>();
    for (const det of relevant) {
      if (seenInThisFrame.has(det.label)) {
        continue;
      }
      seenInThisFrame.add(det.label);

      const prev = this.consecutiveCounts.get(det.label);
      const nextCount =
        prev && now - prev.lastSeen <= FRAME_STALE_MS ? prev.count + 1 : 1;
      this.consecutiveCounts.set(det.label, { count: nextCount, lastSeen: now });
    }

    for (const det of relevant) {
      const tracker = this.consecutiveCounts.get(det.label);
      if (!tracker || tracker.count < CONSECUTIVE_FRAMES_REQUIRED) {
        continue;
      }

      const lastAlert = this.lastAlertedAt.get(det.label);
      if (lastAlert !== undefined && now - lastAlert < CATEGORY_COOLDOWN_MS) {
        continue;
      }

      this.lastAlertedAt.set(det.label, now);
      const capitalized =
        det.label.charAt(0).toUpperCase() + det.label.slice(1);
      return {
        label: det.label,
        spokenWarning: `Warning! ${capitalized} ahead.`,
        timestamp: now,
      };
    }

    return null;
  }
}

