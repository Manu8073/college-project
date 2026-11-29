import {
  CLASS_CONFIDENCE_THRESHOLDS,
  CLASS_FRIENDLY_NAME,
  CLASS_GROUP,
  CONFIRMATION_IOU_MIN,
  CONFIRMATION_MIN_HITS,
  CONFIRMATION_WINDOW_SIZE,
  DEFAULT_CONFIDENCE_THRESHOLD,
  DIRECTION_LEFT_MAX_RATIO,
  DIRECTION_RIGHT_MIN_RATIO,
  DISTANCE_CLOSE_MIN_RATIO,
  DISTANCE_VERY_CLOSE_MIN_RATIO,
  FIND_SPOKEN_TO_CLASS_IDS,
  LARGE_SURFACE_CLASS_IDS,
  OBSTACLE_CLASS_NAMES,
  OBSTACLE_MODEL_INPUT_SIZE,
  OBSTACLE_NMS_IOU_THRESHOLD,
  ObstacleGroup,
  PRIORITY_HAZARD_CLASS_IDS,
  UNSUPPORTED_FIND_CLOSEST,
  WIDE_BOX_AHEAD_RATIO,
} from './obstacleConstants';

export type ObstacleDirection = 'left' | 'ahead' | 'right';
export type ObstacleDistance = 'very close' | 'close' | 'far';

export interface BoundingBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface FrameTransform {
  frameWidth: number;
  frameHeight: number;
  modelSize?: number;
  cropX?: number;
  cropY?: number;
  cropWidth?: number;
  cropHeight?: number;
  rotationDeg?: 0 | 90 | 180 | 270;
}

export interface RawDetection {
  classId: number;
  label: string;
  friendlyName: string;
  confidence: number;
  box: BoundingBox;
}

export interface ObstacleDetection extends RawDetection {
  direction: ObstacleDirection;
  distance: ObstacleDistance;
  heightRatio: number;
  group: ObstacleGroup;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Per-class confidence threshold, falling back to DEFAULT_CONFIDENCE_THRESHOLD.
 */
export function getClassThreshold(classId: number): number {
  return CLASS_CONFIDENCE_THRESHOLDS[classId] ?? DEFAULT_CONFIDENCE_THRESHOLD;
}

/**
 * User-facing spoken name: alias first, then raw class name, then 'unknown'.
 */
export function getFriendlyName(classId: number): string {
  return CLASS_FRIENDLY_NAME[classId] ?? OBSTACLE_CLASS_NAMES[classId] ?? 'unknown';
}

/**
 * Returns the group ('hazard' | 'everyday') for a class, defaulting to 'everyday'.
 */
export function getObstacleGroup(classId: number): ObstacleGroup {
  return CLASS_GROUP[classId] ?? 'everyday';
}

// ─── Tensor transforms ───────────────────────────────────────────────────────

/**
 * Convert NHWC [H, W, 3] Float32Array to NCHW [3, H, W] Float32Array.
 * Used when the TFLite model expects [1, 3, 320, 320] (e.g. YOLO26n exported via litert_torch).
 */
export function nhwcToNchwFloat32(
  nhwc: Float32Array,
  width: number = OBSTACLE_MODEL_INPUT_SIZE,
  height: number = OBSTACLE_MODEL_INPUT_SIZE
): Float32Array {
  const planeSize = width * height;
  const nchw = new Float32Array(planeSize * 3);
  for (let i = 0; i < planeSize; i++) {
    const base = i * 3;
    nchw[i] = nhwc[base];
    nchw[planeSize + i] = nhwc[base + 1];
    nchw[2 * planeSize + i] = nhwc[base + 2];
  }
  return nchw;
}

// ─── IoU / NMS ───────────────────────────────────────────────────────────────

/**
 * Compute Intersection-over-Union of two xyxy boxes.
 */
export function computeIoU(a: BoundingBox, b: BoundingBox): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;

  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Class-aware Greedy NMS in TypeScript.
 */
export function applyNms(
  detections: RawDetection[],
  iouThreshold: number = OBSTACLE_NMS_IOU_THRESHOLD
): RawDetection[] {
  const sorted = [...detections].sort((a, b) => b.confidence - a.confidence);
  const kept: RawDetection[] = [];

  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      if (prev.classId === cand.classId && computeIoU(prev.box, cand.box) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
    }
  }
  return kept;
}

// ─── Box mapping ─────────────────────────────────────────────────────────────

/**
 * Map a box from 320x320 model space back to camera frame coordinates,
 * accounting for crop/letterbox offset+scale and clockwise rotation.
 */
export function mapBoxToFrameSpace(
  box: BoundingBox,
  transform: FrameTransform
): BoundingBox {
  const modelSize = transform.modelSize ?? OBSTACLE_MODEL_INPUT_SIZE;
  const cropW = transform.cropWidth ?? transform.frameWidth;
  const cropH = transform.cropHeight ?? transform.frameHeight;
  const cropX = transform.cropX ?? 0;
  const cropY = transform.cropY ?? 0;

  const scaleX = cropW / modelSize;
  const scaleY = cropH / modelSize;

  let x1 = cropX + box.x1 * scaleX;
  let y1 = cropY + box.y1 * scaleY;
  let x2 = cropX + box.x2 * scaleX;
  let y2 = cropY + box.y2 * scaleY;

  const rot = transform.rotationDeg ?? 0;
  const fw = transform.frameWidth;
  const fh = transform.frameHeight;

  if (rot === 90) {
    const nx1 = y1;
    const ny1 = fw - x2;
    const nx2 = y2;
    const ny2 = fw - x1;
    x1 = nx1;
    y1 = ny1;
    x2 = nx2;
    y2 = ny2;
  } else if (rot === 180) {
    const nx1 = fw - x2;
    const ny1 = fh - y2;
    const nx2 = fw - x1;
    const ny2 = fh - y1;
    x1 = nx1;
    y1 = ny1;
    x2 = nx2;
    y2 = ny2;
  } else if (rot === 270) {
    const nx1 = fh - y2;
    const ny1 = x1;
    const nx2 = fh - y1;
    const ny2 = x2;
    x1 = nx1;
    y1 = ny1;
    x2 = nx2;
    y2 = ny2;
  }

  return {
    x1: Math.max(0, Math.min(x1, x2)),
    y1: Math.max(0, Math.min(y1, y2)),
    x2: Math.max(x1, x2),
    y2: Math.max(y1, y2),
  };
}

// ─── Decode ──────────────────────────────────────────────────────────────────

/**
 * Decode YOLO26n TFLite output [1, 300, 6] -> [x1, y1, x2, y2, conf, class_id].
 * Applies per-class confidence thresholds, filters to approved obstacle classes,
 * maps to frame space, and runs NMS.
 */
export function decodeYoloDetections(
  output: Float32Array,
  transform: FrameTransform,
  _legacyThreshold?: number, // ignored — per-class thresholds are used
  iouThreshold: number = OBSTACLE_NMS_IOU_THRESHOLD
): ObstacleDetection[] {
  const modelSize = transform.modelSize ?? OBSTACLE_MODEL_INPUT_SIZE;
  const stride = 6;
  const rowCount = Math.floor(output.length / stride);
  const raw: RawDetection[] = [];

  for (let i = 0; i < rowCount; i++) {
    const base = i * stride;
    const conf = output[base + 4];
    if (conf < 0.05) continue; // hard floor before class lookup

    const classId = Math.round(output[base + 5]);
    const label = OBSTACLE_CLASS_NAMES[classId];
    if (!label) continue; // not in approved list

    const threshold = getClassThreshold(classId);
    if (conf < threshold) continue;

    let x1 = output[base];
    let y1 = output[base + 1];
    let x2 = output[base + 2];
    let y2 = output[base + 3];

    // Handle normalized [0..1] boxes if a model variant outputs normalized coords
    if (Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) <= 1.5) {
      x1 *= modelSize;
      y1 *= modelSize;
      x2 *= modelSize;
      y2 *= modelSize;
    }

    const mapped = mapBoxToFrameSpace({ x1, y1, x2, y2 }, transform);
    raw.push({
      classId,
      label,
      friendlyName: getFriendlyName(classId),
      confidence: conf,
      box: mapped,
    });
  }

  const deduped = applyNms(raw, iouThreshold);
  const effectiveHeight =
    transform.rotationDeg === 90 || transform.rotationDeg === 270
      ? transform.frameWidth
      : transform.frameHeight;
  const effectiveWidth =
    transform.rotationDeg === 90 || transform.rotationDeg === 270
      ? transform.frameHeight
      : transform.frameWidth;

  return deduped.map((det) => {
    const direction = getDirection(det.box, effectiveWidth);
    const heightRatio = effectiveHeight > 0 ? (det.box.y2 - det.box.y1) / effectiveHeight : 0;
    const distance = getDistanceBucket(det.box, effectiveHeight, det.classId);
    return {
      ...det,
      direction,
      distance,
      heightRatio,
      group: getObstacleGroup(det.classId),
    };
  });
}

// ─── Spatial helpers ─────────────────────────────────────────────────────────

export function getDirection(box: BoundingBox, frameWidth: number): ObstacleDirection {
  if (frameWidth <= 0) return 'ahead';
  const widthRatio = Math.max(0, box.x2 - box.x1) / frameWidth;
  if (widthRatio > WIDE_BOX_AHEAD_RATIO) return 'ahead';
  const centerX = (box.x1 + box.x2) / 2;
  const ratio = centerX / frameWidth;
  if (ratio < DIRECTION_LEFT_MAX_RATIO) return 'left';
  if (ratio > DIRECTION_RIGHT_MIN_RATIO) return 'right';
  return 'ahead';
}

export function getDistanceBucket(
  box: BoundingBox,
  frameHeight: number,
  classId?: number
): ObstacleDistance {
  if (frameHeight <= 0) return 'far';
  const heightRatio = Math.max(0, box.y2 - box.y1) / frameHeight;

  if (classId !== undefined && LARGE_SURFACE_CLASS_IDS.has(classId)) {
    // Large surfaces (table, desk, bed, couch) often fill much of the frame;
    // require both bottom edge near frame bottom AND large height to be 'very close'.
    const bottomRatio = Math.max(0, box.y2) / frameHeight;
    if (bottomRatio >= 0.9 && heightRatio >= 0.65) return 'very close';
    if (bottomRatio >= 0.65 || heightRatio >= 0.35) return 'close';
    return 'far';
  }

  if (heightRatio >= DISTANCE_VERY_CLOSE_MIN_RATIO) return 'very close';
  if (heightRatio >= DISTANCE_CLOSE_MIN_RATIO) return 'close';
  return 'far';
}

const DISTANCE_RANK: Record<ObstacleDistance, number> = {
  'very close': 3,
  close: 2,
  far: 1,
};

/**
 * Prioritize person/animal hazards first, then closest object ahead, then closest overall, then confidence.
 */
export function pickPriorityObstacle(
  detections: ObstacleDetection[]
): ObstacleDetection | null {
  if (detections.length === 0) return null;

  const sorted = [...detections].sort((a, b) => {
    const aPri = PRIORITY_HAZARD_CLASS_IDS.has(a.classId) ? 1 : 0;
    const bPri = PRIORITY_HAZARD_CLASS_IDS.has(b.classId) ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;

    const aAhead = a.direction === 'ahead' ? 1 : 0;
    const bAhead = b.direction === 'ahead' ? 1 : 0;
    if (aAhead !== bAhead) return bAhead - aAhead;

    const distDiff = DISTANCE_RANK[b.distance] - DISTANCE_RANK[a.distance];
    if (distDiff !== 0) return distDiff;

    if (Math.abs(b.heightRatio - a.heightRatio) > 0.02) {
      return b.heightRatio - a.heightRatio;
    }
    return b.confidence - a.confidence;
  });

  return sorted[0];
}

export function formatObstacleAlert(obstacle: ObstacleDetection): string {
  const name = obstacle.friendlyName ?? obstacle.label;
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  return `${cap} ${obstacle.direction}, ${obstacle.distance}`;
}

// ─── Temporal confirmation tracker ───────────────────────────────────────────

interface TrackedEntry {
  classId: number;
  direction: ObstacleDirection;
  box: BoundingBox;
  confidence: number;
}

type FrameSlot = TrackedEntry[];

/**
 * Maintains a sliding window of the last CONFIRMATION_WINDOW_SIZE frames.
 * An object is "confirmed" only if it appears in >= CONFIRMATION_MIN_HITS frames,
 * matching by classId + direction + IoU > CONFIRMATION_IOU_MIN.
 *
 * Returns the confirmed detections with averaged confidence scores.
 */
export class ObstacleTracker {
  private window: FrameSlot[] = [];
  private readonly windowSize: number;
  private readonly minHits: number;
  private readonly iouMin: number;

  constructor(
    windowSize: number = CONFIRMATION_WINDOW_SIZE,
    minHits: number = CONFIRMATION_MIN_HITS,
    iouMin: number = CONFIRMATION_IOU_MIN
  ) {
    this.windowSize = windowSize;
    this.minHits = minHits;
    this.iouMin = iouMin;
  }

  /** Push a new frame's detections into the ring buffer. */
  pushFrame(detections: ObstacleDetection[]): void {
    const slot: FrameSlot = detections.map((d) => ({
      classId: d.classId,
      direction: d.direction,
      box: d.box,
      confidence: d.confidence,
    }));
    this.window.push(slot);
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }
  }

  /**
   * Return confirmed detections from the latest frame that have been seen
   * in >= minHits of the last windowSize frames with matching class+direction+IoU.
   * Confidence is averaged across matching hits.
   */
  getConfirmed(latestDetections: ObstacleDetection[]): ObstacleDetection[] {
    if (this.window.length === 0) return [];
    const confirmed: ObstacleDetection[] = [];

    for (const det of latestDetections) {
      let hits = 0;
      let confSum = det.confidence;

      for (const slot of this.window) {
        for (const entry of slot) {
          if (
            entry.classId === det.classId &&
            entry.direction === det.direction &&
            computeIoU(entry.box, det.box) >= this.iouMin
          ) {
            hits++;
            confSum += entry.confidence;
            break; // one match per frame is enough
          }
        }
      }

      if (hits >= this.minHits) {
        const avgConf = confSum / (hits + 1);
        confirmed.push({ ...det, confidence: avgConf });
      }
    }

    return confirmed;
  }

  reset(): void {
    this.window = [];
  }
}

// ─── Find-mode & surface query helpers ───────────────────────────────────────

export interface ParsedFindQuery {
  targetName: string;
  classIds: number[] | null;
  closestSupported: string | null;
  surfaceHint: 'table' | 'bed' | null;
}

/**
 * Parse "find my phone", "is there a bottle on the table", "look for my keys on the bed", etc.
 * Ignores the location phrase for target matching, but keeps surfaceHint for optional overlap check.
 */
export function parseFindQuery(transcript: string): ParsedFindQuery | null {
  const raw = transcript.toLowerCase().replace(/[^\w\s']/g, ' ').replace(/\s+/g, ' ').trim();
  const match = raw.match(
    /^(?:can you\s+|please\s+)?(?:find|look for|search for|where is|is there|detect)\s+(.+)$/i
  );
  if (!match) return null;

  let phrase = match[1].trim();
  let surfaceHint: 'table' | 'bed' | null = null;
  const locMatch = phrase.match(
    /\s+(?:on|near|under|by|beside|next to|in)\s+(?:the\s+|my\s+)?(table|desk|bed|couch|sofa)\b.*$/i
  );
  if (locMatch) {
    const locWord = locMatch[1].toLowerCase();
    if (locWord === 'table' || locWord === 'desk') surfaceHint = 'table';
    else if (locWord === 'bed') surfaceHint = 'bed';
    phrase = phrase.slice(0, locMatch.index).trim();
  } else {
    // Strip relative/generic location phrases ("in front of me", "on my left", "near me", "here", etc.)
    phrase = phrase
      .replace(
        /\s+(?:in front of me|in front|ahead of me|ahead|near me|around me|beside me|next to me|on my left|on my right|to my left|to my right|on the left|on the right|here|around|nearby|in the room|on the floor).*$/i,
        ''
      )
      .trim();
  }

  // Strip leading articles/possessives ("my", "a", "an", "the", "any")
  phrase = phrase.replace(/^(?:my|a|an|the|any|some)\s+/i, '').trim();
  if (!phrase || /^(?:objects?|obstacles?)$/i.test(phrase)) return null;

  const singular = phrase.endsWith('s') && !FIND_SPOKEN_TO_CLASS_IDS[phrase]
    ? phrase.slice(0, -1)
    : phrase;

  const classIds =
    FIND_SPOKEN_TO_CLASS_IDS[phrase] ??
    FIND_SPOKEN_TO_CLASS_IDS[singular] ??
    null;

  if (classIds) {
    return { targetName: phrase, classIds, closestSupported: null, surfaceHint };
  }

  const closestSupported =
    UNSUPPORTED_FIND_CLOSEST[phrase] ??
    UNSUPPORTED_FIND_CLOSEST[singular] ??
    null;

  return { targetName: phrase, classIds: null, closestSupported, surfaceHint };
}

/**
 * Matches "what's on the table" / "what is on the bed" / "what's on my desk".
 */
export function isWhatOnSurfaceQuery(transcript: string): 'table' | 'bed' | null {
  const m = transcript
    .toLowerCase()
    .match(/\bwhat(?:'s|\s+is)\s+on\s+(?:the\s+|my\s+)?(table|desk|bed)\b/i);
  if (!m) return null;
  return m[1].toLowerCase() === 'bed' ? 'bed' : 'table';
}

/**
 * Returns true when itemBox clearly overlaps at least one surfaceBox
 * (intersection / itemBox area >= 0.25).
 */
export function checkBoxOnSurface(itemBox: BoundingBox, surfaceBoxes: BoundingBox[]): boolean {
  const itemArea = Math.max(0, itemBox.x2 - itemBox.x1) * Math.max(0, itemBox.y2 - itemBox.y1);
  if (itemArea <= 0) return false;
  for (const s of surfaceBoxes) {
    const ix1 = Math.max(itemBox.x1, s.x1);
    const iy1 = Math.max(itemBox.y1, s.y1);
    const ix2 = Math.min(itemBox.x2, s.x2);
    const iy2 = Math.min(itemBox.y2, s.y2);
    const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
    if (inter / itemArea >= 0.25) return true;
  }
  return false;
}
