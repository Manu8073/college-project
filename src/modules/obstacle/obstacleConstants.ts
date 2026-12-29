/**
 * Obstacle detection constants and thresholds.
 *
 * NOTE: Distance bucket thresholds below are UNCALIBRATED ESTIMATES based on
 * bounding-box height relative to camera frame height (boxHeight / frameHeight).
 */

export const OBSTACLE_MODEL_INPUT_SIZE = 320;

/**
 * Default minimum detection confidence threshold.
 * Per-class overrides are in CLASS_CONFIDENCE_THRESHOLDS.
 */
export const DEFAULT_CONFIDENCE_THRESHOLD = 0.35;

/**
 * Legacy alias kept for backward-compat with any existing callers.
 * Prefer DEFAULT_CONFIDENCE_THRESHOLD or getClassThreshold().
 */
export const OBSTACLE_CONFIDENCE_THRESHOLD = DEFAULT_CONFIDENCE_THRESHOLD;

/** IoU threshold used if NMS deduplication is applied. */
export const OBSTACLE_NMS_IOU_THRESHOLD = 0.45;

/** Cap frame processing at 5 FPS (200ms minimum interval between processed frames). */
export const OBSTACLE_MAX_FPS = 5;
export const OBSTACLE_MIN_FRAME_INTERVAL_MS = Math.floor(1000 / OBSTACLE_MAX_FPS);

/** Minimum interval between spoken obstacle alerts (ms). */
export const OBSTACLE_ALERT_COOLDOWN_MS = 2000;

/** Auto-stop obstacle scan after 5 minutes (300s) in standalone Detect mode. */
export const OBSTACLE_AUTO_STOP_MS = 300000;

/** Lead time before auto-stop to speak warning ("Scan will stop in 30 seconds..."). */
export const OBSTACLE_AUTO_STOP_WARN_LEAD_MS = 30000;

/** Horizontal center-x thresholds (fraction of frame width). */
export const DIRECTION_LEFT_MAX_RATIO = 1 / 3;
export const DIRECTION_RIGHT_MIN_RATIO = 2 / 3;

/** Any box wider than 55% of frame width is always 'ahead'. */
export const WIDE_BOX_AHEAD_RATIO = 0.55;

/**
 * Uncalibrated distance estimate thresholds (boxHeight / frameHeight).
 * - >= 0.45 -> 'very close'
 * - >= 0.20 -> 'close'
 * - <  0.20 -> 'far'
 */
export const DISTANCE_VERY_CLOSE_MIN_RATIO = 0.45;
export const DISTANCE_CLOSE_MIN_RATIO = 0.2;

/**
 * Temporal confirmation: an object must appear in at least CONFIRMATION_MIN_HITS
 * of the last CONFIRMATION_WINDOW_SIZE frames (same class + IoU > CONFIRMATION_IOU_MIN)
 * before it is announced.
 */
export const CONFIRMATION_WINDOW_SIZE = 4;
export const CONFIRMATION_MIN_HITS = 2;
export const CONFIRMATION_IOU_MIN = 0.3;

/** Max new announcements per 2-second window for everyday-group objects. */
export const EVERYDAY_ANNOUNCE_INTERVAL_MS = 2000;

/** Same label+direction+distance bucket must not repeat within 6 seconds. */
export const SAME_ALERT_SUPPRESS_MS = 6000;

/** Everyday items only re-announce if out of view for 5 seconds (or distance changes). */
export const EVERYDAY_OUT_OF_VIEW_MS = 5000;

/** Large surfaces (table, desk, bed, couch) announce at most once per 10s unless distance changes. */
export const LARGE_SURFACE_SUPPRESS_MS = 10000;

/** Large surface class IDs: desk(11), dining table(30), coffee table(45), bed(49), couch(38). */
export const LARGE_SURFACE_CLASS_IDS = new Set<number>([11, 30, 45, 49, 38]);

/** Person and animal class IDs: prioritized ahead of other hazards (still HIGH). */
export const PRIORITY_HAZARD_CLASS_IDS = new Set<number>([0, 65, 80, 97, 146, 313]);

/** Find-mode scan timeout (15s) and confident match threshold (0.60). */
export const FIND_MODE_TIMEOUT_MS = 15000;
export const FIND_CONFIDENT_THRESHOLD = 0.6;

/** Alert speech rate (~12% faster than normal 0.50 on Android TTS). */
export const ALERT_TTS_RATE = 0.56;

/** Minimum lane blockage score [0..1] for a lane to count as blocked. */
export const LANE_BLOCKED_THRESHOLD = 0.35;

/** Minimum margin by which a clearer lane must beat the blocked/worst lane. */
export const LANE_ADVICE_MARGIN = 0.25;

/** Consecutive frames required before flipping advice side (left <-> right). */
export const ADVICE_FLIP_FRAMES = 3;

/** Cooldown preventing opposite left/right advice within 6s. */
export const OPPOSITE_ADVICE_COOLDOWN_MS = 6000;

/** Minimum interval between normal guidance sentences (ms). */
export const WALK_THROTTLE_MS = 3000;

/** Minimum interval between critical escalation guidance sentences (ms). */
export const CRITICAL_THROTTLE_MS = 1500;

/** Minimum interval between repeated "Path looks clear ahead." messages (ms). */
export const CLEAR_REPEAT_MS = 10000;

/** Drop identical guidance sentences within this window (ms). */
export const DUPLICATE_SUPPRESS_MS = 6000;

/** Drop guidance sentences older than 1.0s when their turn comes. */
export const GUIDANCE_STALE_DROP_MS = 1000;

/** All lane scores must be below 0.15 for "Path looks clear ahead." */
export const CLEAR_LANE_SCORE_MAX = 0.15;

/** Any box (including everyday items) covering >35% of frame area blocks clear-ahead. */
export const LARGE_ANY_BOX_AREA_RATIO = 0.35;

/** Debug PNG frame saving flag (off by default). */
export const OBSTACLE_DEBUG_SAVE_FRAMES = false;

/**
 * Combined obstacle class list from Objects365.
 * Includes the original 34 hazard/mobility classes plus "everyday" objects.
 */
export const OBSTACLE_CLASS_NAMES: Record<number, string> = {
  // ── Hazards / people / vehicles / animals ──────────────────────────────
  0: 'person',
  8: 'car',
  20: 'potted plant',
  26: 'bench',
  46: 'suv',
  58: 'bicycle',
  62: 'van',
  65: 'horse',
  72: 'motorcycle',
  79: 'truck',
  80: 'cow',
  85: 'bus',
  91: 'traffic cone',
  97: 'dog',
  105: 'pickup truck',
  112: 'trolley',
  137: 'stroller',
  146: 'cat',
  179: 'ladder',
  187: 'fire hydrant',
  220: 'wheelchair',
  230: 'fire truck',
  234: 'tricycle',
  289: 'rickshaw',
  313: 'donkey',
  355: 'ambulance',

  // ── Furniture ─────────────────────────────────────────────────────────
  2: 'chair',
  6: 'cabinet',
  11: 'desk',
  30: 'dining table',
  36: 'stool',
  38: 'couch',
  45: 'coffee table',
  49: 'bed',

  // ── Storage / waste ───────────────────────────────────────────────────
  35: 'trash bin',
  44: 'barrel',

  // ── Everyday / small items ────────────────────────────────────────────
  4: 'lamp',
  5: 'bottle',
  7: 'cup',
  9: 'glasses',
  12: 'handbag',
  14: 'book',
  18: 'pillow',
  23: 'tv',
  31: 'umbrella',
  37: 'backpack',
  63: 'watch',
  68: 'camera',
  74: 'laptop',
  77: 'cell phone',
  81: 'power outlet',
  82: 'clock',
  93: 'keyboard',
  103: 'mouse',
  104: 'telephone',
  114: 'remote',
  123: 'head phone',
  168: 'folder',
  177: 'suitcase',
  192: 'extension cord',
  203: 'clutch',
  233: 'notepaper',
  241: 'earphone',
  261: 'tablet',
  265: 'key',
};

/**
 * Per-class confidence thresholds.
 * Falls back to DEFAULT_CONFIDENCE_THRESHOLD for unlisted classes.
 *
 * Groups:
 *  - Hazards / people / vehicles / animals : 0.50
 *  - Furniture                             : 0.35
 *  - Small everyday items                  : 0.30
 */
export const CLASS_CONFIDENCE_THRESHOLDS: Record<number, number> = {
  // Hazards / people / vehicles / animals — 0.50
  0: 0.50, 8: 0.50, 26: 0.50, 46: 0.50, 58: 0.50, 62: 0.50,
  65: 0.50, 72: 0.50, 79: 0.50, 80: 0.50, 85: 0.50, 91: 0.50, 97: 0.50,
  105: 0.50, 112: 0.50, 137: 0.50, 146: 0.50, 179: 0.50, 187: 0.50,
  220: 0.50, 230: 0.50, 234: 0.50, 289: 0.50, 313: 0.50, 355: 0.50,

  // Furniture & plants — 0.35
  2: 0.35, 6: 0.35, 11: 0.35, 20: 0.35, 30: 0.35, 36: 0.35, 38: 0.35, 45: 0.35, 49: 0.35,

  // Small everyday items — 0.30
  4: 0.30, 5: 0.30, 7: 0.30, 9: 0.30, 12: 0.30, 14: 0.30, 18: 0.30,
  23: 0.30, 31: 0.30, 37: 0.30, 63: 0.30, 68: 0.30, 74: 0.30, 77: 0.30,
  81: 0.30, 82: 0.30, 93: 0.30, 103: 0.30, 104: 0.30, 114: 0.30, 123: 0.30,
  168: 0.30, 177: 0.30, 192: 0.30, 203: 0.30, 233: 0.30, 241: 0.30, 261: 0.30, 265: 0.30,
};

/**
 * Friendly spoken name overrides.
 * Aliases multiple class IDs to a single user-facing word (e.g. all bag types → "bag").
 */
export const CLASS_FRIENDLY_NAME: Record<number, string> = {
  12: 'bag',
  37: 'bag',
  177: 'bag',
  203: 'bag',
  11: 'table',
  30: 'table',
  45: 'table',
  6: 'cupboard',
  44: 'bucket',
  35: 'bucket',
  14: 'notebook',
  233: 'notebook',
  168: 'notebook',
  123: 'headphone',
  241: 'headphone',
  77: 'phone',
  104: 'phone',
  20: 'plant',
};

/**
 * Alias map: spoken alias → list of raw class names it matches.
 * Used when parsing "find <alias>" user intents.
 */
export const OBSTACLE_ALIASES: Record<string, string[]> = {
  bag: ['handbag', 'backpack', 'suitcase', 'clutch'],
  table: ['desk', 'dining table', 'coffee table'],
  cupboard: ['cabinet'],
  bucket: ['barrel', 'trash bin'],
  notebook: ['book', 'notepaper', 'folder'],
  headphone: ['head phone', 'earphone'],
  phone: ['cell phone', 'telephone'],
};

/**
 * Two groups for priority handling:
 *  - hazard   : person, vehicles, animals, and furniture obstacles
 *               (HIGH priority, interrupts everyday speech)
 *  - everyday : small personal items (NORMAL priority, never interrupts,
 *               dropped if > 3s old when its turn comes)
 */
export type ObstacleGroup = 'hazard' | 'everyday';

export const CLASS_GROUP: Record<number, ObstacleGroup> = {
  // hazard: people, vehicles, animals, and furniture obstacles
  0: 'hazard', 2: 'hazard', 6: 'hazard', 8: 'hazard', 11: 'hazard',
  26: 'hazard', 30: 'hazard', 35: 'hazard', 36: 'hazard', 38: 'hazard', 44: 'hazard',
  45: 'hazard', 46: 'hazard', 58: 'hazard', 62: 'hazard', 65: 'hazard', 72: 'hazard',
  79: 'hazard', 80: 'hazard', 85: 'hazard', 91: 'hazard', 97: 'hazard', 105: 'hazard',
  112: 'hazard', 137: 'hazard', 146: 'hazard', 179: 'hazard', 187: 'hazard',
  220: 'hazard', 230: 'hazard', 234: 'hazard', 289: 'hazard', 313: 'hazard', 355: 'hazard',
  // everyday
  4: 'everyday', 5: 'everyday', 7: 'everyday', 9: 'everyday', 12: 'everyday',
  14: 'everyday', 18: 'everyday', 20: 'everyday', 23: 'everyday', 31: 'everyday', 37: 'everyday',
  49: 'everyday', 63: 'everyday', 68: 'everyday', 74: 'everyday', 77: 'everyday',
  81: 'everyday', 82: 'everyday', 93: 'everyday', 103: 'everyday', 104: 'everyday',
  114: 'everyday', 123: 'everyday', 168: 'everyday', 177: 'everyday', 192: 'everyday',
  203: 'everyday', 233: 'everyday', 241: 'everyday', 261: 'everyday', 265: 'everyday',
};

/**
 * Everyday items allowed during automatic scan:
 * laptop, phone, bottle, cup, bag, book/notebook, keys, headphones, plant, pillow.
 * Noise classes (lamp, bed, etc.) are excluded from automatic scan
 * and only surfaced for "what's around me", "what's on the table/bed", or "find <object>".
 */
export const AUTO_EVERYDAY_CLASS_IDS = new Set<number>([
  5,   // bottle
  7,   // cup
  12,  // handbag -> bag
  14,  // book -> notebook
  18,  // pillow
  20,  // potted plant -> plant
  37,  // backpack -> bag
  74,  // laptop
  77,  // cell phone -> phone
  104, // telephone -> phone
  123, // head phone -> headphone
  168, // folder -> notebook
  177, // suitcase -> bag
  203, // clutch -> bag
  233, // notepaper -> notebook
  241, // earphone -> headphone
  265, // key
]);

/**
 * Spoken object name -> model class IDs for "find <object>" mode.
 */
export const FIND_SPOKEN_TO_CLASS_IDS: Record<string, number[]> = {
  phone: [77, 104],
  mobile: [77, 104],
  'cell phone': [77],
  telephone: [104],
  'water bottle': [5],
  bottle: [5],
  specs: [9],
  spectacles: [9],
  eyeglasses: [9],
  glasses: [9],
  plant: [20],
  'potted plant': [20],
  key: [265],
  keys: [265],
  pillow: [18],
  bag: [12, 37, 177, 203],
  handbag: [12],
  backpack: [37],
  suitcase: [177],
  clutch: [203],
  table: [11, 30, 45],
  desk: [11],
  'dining table': [30],
  'coffee table': [45],
  cupboard: [6],
  cabinet: [6],
  shelf: [6],
  bucket: [44, 35],
  barrel: [44],
  'trash bin': [35],
  bin: [35],
  notebook: [14, 233, 168],
  book: [14],
  notepaper: [233],
  folder: [168],
  headphone: [123, 241],
  headphones: [123, 241],
  earphone: [241],
  earphones: [241],
  laptop: [74],
  cup: [7],
  mug: [7],
  watch: [63],
  remote: [114],
  tv: [23],
  television: [23],
  keyboard: [93],
  mouse: [103],
  chair: [2],
  bed: [49],
  couch: [38],
  sofa: [38],
  lamp: [4],
  umbrella: [31],
  camera: [68],
  clock: [82],
  tablet: [261],
  'extension cord': [192],
  'power outlet': [81],
  person: [0],
  dog: [97],
  cat: [146],
};

/**
 * Closest supported class hint for common objects not in the model.
 */
export const UNSUPPORTED_FIND_CLOSEST: Record<string, string | null> = {
  cable: 'extension cord',
  cord: 'extension cord',
  wire: 'extension cord',
  charger: null,
  wallet: 'bag',
  purse: 'bag',
  pen: null,
  pencil: null,
  spectacle: 'glasses',
};
