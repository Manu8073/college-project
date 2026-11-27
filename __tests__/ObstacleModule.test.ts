import { CameraService, FrameStreamHandler, FrameStreamPayload } from '../src/core/CameraService';
import {
  ObstacleDetector,
  ObstacleModelLoadError,
  TfliteObstacleDetector,
  createObstacleModule,
} from '../src/modules/ObstacleModule';
import {
  CLASS_CONFIDENCE_THRESHOLDS,
  CLASS_FRIENDLY_NAME,
  DEFAULT_CONFIDENCE_THRESHOLD,
  OBSTACLE_CLASS_NAMES,
} from '../src/modules/obstacle/obstacleConstants';
import {
  ObstacleDetection,
  ObstacleTracker,
  applyNms,
  decodeYoloDetections,
  formatObstacleAlert,
  getClassThreshold,
  getDirection,
  getDistanceBucket,
  getFriendlyName,
  getObstacleGroup,
  mapBoxToFrameSpace,
  nhwcToNchwFloat32,
  pickPriorityObstacle,
} from '../src/modules/obstacle/obstacleUtils';

jest.mock('react-native', () => ({
  StyleSheet: { create: (s: Record<string, unknown>) => s },
  View: 'View',
}));

jest.mock('expo-camera', () => ({
  Camera: {
    getCameraPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
    requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  },
  CameraView: 'CameraView',
}));

jest.mock('react-native-fast-tflite', () => ({
  loadTensorflowModel: jest.fn(),
}));

function makeDetectionTensor(
  rows: Array<[number, number, number, number, number, number]>
): ArrayBuffer {
  const arr = new Float32Array(300 * 6);
  rows.forEach((row, idx) => {
    arr.set(row, idx * 6);
  });
  return arr.buffer;
}

function makePayload(overrides: Partial<FrameStreamPayload> = {}): FrameStreamPayload {
  return {
    rgbFloat32: new Float32Array(320 * 320 * 3),
    frameWidth: 720,
    frameHeight: 1280,
    cropX: 0,
    cropY: 280,
    cropWidth: 720,
    cropHeight: 720,
    rotationDeg: 0,
    timestamp: 1000,
    ...overrides,
  };
}

function makeObstacleDet(overrides: Partial<ObstacleDetection> = {}): ObstacleDetection {
  return {
    classId: 0,
    label: 'person',
    friendlyName: 'person',
    confidence: 0.9,
    box: { x1: 300, y1: 100, x2: 400, y2: 500 },
    direction: 'ahead',
    distance: 'close',
    heightRatio: 0.31,
    group: 'hazard',
    ...overrides,
  };
}

// ─── Constants ────────────────────────────────────────────────────────────────

describe('obstacleConstants — class list and thresholds', () => {
  test('expanded class list includes all original 34 classes', () => {
    expect(OBSTACLE_CLASS_NAMES[0]).toBe('person');
    expect(OBSTACLE_CLASS_NAMES[289]).toBe('rickshaw');
    expect(OBSTACLE_CLASS_NAMES[355]).toBe('ambulance');
  });

  test('expanded class list includes everyday classes', () => {
    expect(OBSTACLE_CLASS_NAMES[74]).toBe('laptop');
    expect(OBSTACLE_CLASS_NAMES[5]).toBe('bottle');
    expect(OBSTACLE_CLASS_NAMES[11]).toBe('desk');
    expect(OBSTACLE_CLASS_NAMES[77]).toBe('cell phone');
    expect(OBSTACLE_CLASS_NAMES[261]).toBe('tablet');
    expect(OBSTACLE_CLASS_NAMES[45]).toBe('coffee table');
    expect(OBSTACLE_CLASS_NAMES[49]).toBe('bed');
  });

  test('default threshold is 0.35', () => {
    expect(DEFAULT_CONFIDENCE_THRESHOLD).toBe(0.35);
  });

  test('per-class thresholds: hazard = 0.50', () => {
    expect(CLASS_CONFIDENCE_THRESHOLDS[0]).toBe(0.50);   // person
    expect(CLASS_CONFIDENCE_THRESHOLDS[8]).toBe(0.50);   // car
    expect(CLASS_CONFIDENCE_THRESHOLDS[97]).toBe(0.50);  // dog
  });

  test('per-class thresholds: furniture = 0.35', () => {
    expect(CLASS_CONFIDENCE_THRESHOLDS[2]).toBe(0.35);   // chair
    expect(CLASS_CONFIDENCE_THRESHOLDS[11]).toBe(0.35);  // desk
    expect(CLASS_CONFIDENCE_THRESHOLDS[49]).toBe(0.35);  // bed
  });

  test('per-class thresholds: small items = 0.30', () => {
    expect(CLASS_CONFIDENCE_THRESHOLDS[5]).toBe(0.30);   // bottle
    expect(CLASS_CONFIDENCE_THRESHOLDS[74]).toBe(0.30);  // laptop
    expect(CLASS_CONFIDENCE_THRESHOLDS[77]).toBe(0.30);  // cell phone
    expect(CLASS_CONFIDENCE_THRESHOLDS[265]).toBe(0.30); // key
  });

  test('alias map has correct friendly names', () => {
    expect(CLASS_FRIENDLY_NAME[12]).toBe('bag');   // handbag
    expect(CLASS_FRIENDLY_NAME[37]).toBe('bag');   // backpack
    expect(CLASS_FRIENDLY_NAME[177]).toBe('bag');  // suitcase
    expect(CLASS_FRIENDLY_NAME[203]).toBe('bag');  // clutch
    expect(CLASS_FRIENDLY_NAME[11]).toBe('table'); // desk
    expect(CLASS_FRIENDLY_NAME[30]).toBe('table'); // dining table
    expect(CLASS_FRIENDLY_NAME[45]).toBe('table'); // coffee table
    expect(CLASS_FRIENDLY_NAME[6]).toBe('cupboard');
    expect(CLASS_FRIENDLY_NAME[44]).toBe('bucket');
    expect(CLASS_FRIENDLY_NAME[35]).toBe('bucket');
    expect(CLASS_FRIENDLY_NAME[123]).toBe('headphone');
    expect(CLASS_FRIENDLY_NAME[241]).toBe('headphone');
    expect(CLASS_FRIENDLY_NAME[77]).toBe('phone');
    expect(CLASS_FRIENDLY_NAME[104]).toBe('phone');
  });
});

// ─── Utils — helpers ─────────────────────────────────────────────────────────

describe('obstacleUtils — getClassThreshold', () => {
  test('returns per-class threshold for known classes', () => {
    expect(getClassThreshold(5)).toBe(0.30);    // bottle
    expect(getClassThreshold(0)).toBe(0.50);    // person
    expect(getClassThreshold(2)).toBe(0.35);    // chair
  });

  test('returns DEFAULT_CONFIDENCE_THRESHOLD for unknown class', () => {
    expect(getClassThreshold(999)).toBe(DEFAULT_CONFIDENCE_THRESHOLD);
    expect(getClassThreshold(9999)).toBe(DEFAULT_CONFIDENCE_THRESHOLD);
  });
});

describe('obstacleUtils — getFriendlyName', () => {
  test('returns alias for mapped classes', () => {
    expect(getFriendlyName(12)).toBe('bag');
    expect(getFriendlyName(77)).toBe('phone');
    expect(getFriendlyName(11)).toBe('table');
    expect(getFriendlyName(6)).toBe('cupboard');
    expect(getFriendlyName(123)).toBe('headphone');
  });

  test('falls back to class name for unmapped classes', () => {
    expect(getFriendlyName(0)).toBe('person');
    expect(getFriendlyName(8)).toBe('car');
    expect(getFriendlyName(74)).toBe('laptop');
  });

  test('returns unknown for unrecognised class id', () => {
    expect(getFriendlyName(9999)).toBe('unknown');
  });
});

describe('obstacleUtils — getObstacleGroup', () => {
  test('person, car, chair, desk, dining table, cabinet are hazard', () => {
    expect(getObstacleGroup(0)).toBe('hazard');   // person
    expect(getObstacleGroup(8)).toBe('hazard');   // car
    expect(getObstacleGroup(2)).toBe('hazard');   // chair
    expect(getObstacleGroup(11)).toBe('hazard');  // desk
    expect(getObstacleGroup(30)).toBe('hazard');  // dining table
    expect(getObstacleGroup(6)).toBe('hazard');   // cabinet
  });

  test('laptop / bottle / phone are everyday', () => {
    expect(getObstacleGroup(74)).toBe('everyday');
    expect(getObstacleGroup(5)).toBe('everyday');
    expect(getObstacleGroup(77)).toBe('everyday');
  });
});

// ─── Utils — layout, mapping, NMS, direction, distance ───────────────────────

describe('ObstacleUtils — layout, mapping, NMS, direction, distance', () => {
  test('nhwcToNchwFloat32 converts interleaved RGB to planar CHW', () => {
    const nhwc = new Float32Array([
      0.1, 0.2, 0.3,
      0.4, 0.5, 0.6,
      0.7, 0.8, 0.9,
      1.0, 0.0, 0.5,
    ]);
    const nchw = nhwcToNchwFloat32(nhwc, 2, 2);
    expect(Array.from(nchw.slice(0, 4)).map((v) => Number(v.toFixed(1)))).toEqual([0.1, 0.4, 0.7, 1.0]);
    expect(Array.from(nchw.slice(4, 8)).map((v) => Number(v.toFixed(1)))).toEqual([0.2, 0.5, 0.8, 0.0]);
    expect(Array.from(nchw.slice(8, 12)).map((v) => Number(v.toFixed(1)))).toEqual([0.3, 0.6, 0.9, 0.5]);
  });

  test.each([
    ['left', 50, 'left'],
    ['ahead', 300, 'ahead'],
    ['right', 550, 'right'],
  ] as const)('getDirection %s at centerX=%i', (_name, cx, expected) => {
    expect(getDirection({ x1: cx - 20, y1: 0, x2: cx + 20, y2: 100 }, 600)).toBe(expected);
  });

  test.each([
    ['very close', 500, 'very close'],
    ['close', 250, 'close'],
    ['far', 100, 'far'],
  ] as const)('getDistanceBucket %s at height=%i', (_name, h, expected) => {
    expect(getDistanceBucket({ x1: 0, y1: 0, x2: 100, y2: h }, 1000)).toBe(expected);
  });

  test('applyNms returns empty array for empty input', () => {
    expect(applyNms([])).toEqual([]);
  });

  test('mapBoxToFrameSpace handles center-crop offset and scale', () => {
    const mapped = mapBoxToFrameSpace(
      { x1: 0, y1: 0, x2: 160, y2: 320 },
      { frameWidth: 720, frameHeight: 1280, cropX: 0, cropY: 280, cropWidth: 720, cropHeight: 720 }
    );
    expect(mapped.x1).toBe(0);
    expect(mapped.y1).toBe(280);
    expect(mapped.x2).toBe(360);
    expect(mapped.y2).toBe(1000);
  });

  test('mapBoxToFrameSpace handles 90deg rotation', () => {
    const mapped = mapBoxToFrameSpace(
      { x1: 0, y1: 0, x2: 160, y2: 320 },
      { frameWidth: 320, frameHeight: 320, cropX: 0, cropY: 0, cropWidth: 320, cropHeight: 320, rotationDeg: 90 }
    );
    expect(mapped).toEqual({ x1: 0, y1: 160, x2: 320, y2: 320 });
  });

  test('applyNms suppresses overlapping same-class boxes and keeps distinct ones', () => {
    const kept = applyNms(
      [
        { classId: 0, label: 'person', friendlyName: 'person', confidence: 0.9, box: { x1: 0, y1: 0, x2: 100, y2: 100 } },
        { classId: 0, label: 'person', friendlyName: 'person', confidence: 0.7, box: { x1: 5, y1: 5, x2: 100, y2: 100 } },
        { classId: 2, label: 'chair', friendlyName: 'chair', confidence: 0.8, box: { x1: 5, y1: 5, x2: 100, y2: 100 } },
      ],
      0.45
    );
    expect(kept).toHaveLength(2);
    expect(kept.map((d) => d.label)).toEqual(['person', 'chair']);
  });

  test('decodeYoloDetections uses per-class thresholds: bottle at 0.31 passes (threshold 0.30), chair at 0.34 fails (threshold 0.35)', () => {
    const out = new Float32Array(
      makeDetectionTensor([
        [80, 20, 240, 300, 0.91, 0],  // person — threshold 0.50 — passes
        [10, 10, 100, 200, 0.31, 5],  // bottle — threshold 0.30 — passes (0.31 >= 0.30)
        [10, 10, 100, 100, 0.34, 2],  // chair  — threshold 0.35 — fails (0.34 < 0.35)
      ])
    );
    const dets = decodeYoloDetections(out, {
      frameWidth: 320,
      frameHeight: 320,
      cropX: 0,
      cropY: 0,
      cropWidth: 320,
      cropHeight: 320,
    });
    const labels = dets.map((d) => d.label).sort();
    expect(labels).toContain('person');
    expect(labels).toContain('bottle');
    expect(labels).not.toContain('chair');
  });

  test('decodeYoloDetections attaches friendlyName and group', () => {
    const out = new Float32Array(
      makeDetectionTensor([
        [80, 20, 240, 300, 0.91, 0],  // person
        [10, 10, 100, 200, 0.5, 12],  // handbag -> bag
      ])
    );
    const dets = decodeYoloDetections(out, {
      frameWidth: 320,
      frameHeight: 320,
      cropX: 0,
      cropY: 0,
      cropWidth: 320,
      cropHeight: 320,
    });
    const person = dets.find((d) => d.classId === 0);
    const bag = dets.find((d) => d.classId === 12);
    expect(person?.friendlyName).toBe('person');
    expect(person?.group).toBe('hazard');
    expect(bag?.friendlyName).toBe('bag');
    expect(bag?.group).toBe('everyday');
  });

  test('formatObstacleAlert uses friendlyName', () => {
    const det = makeObstacleDet({ classId: 12, label: 'handbag', friendlyName: 'bag', direction: 'left', distance: 'close' });
    expect(formatObstacleAlert(det)).toBe('Bag left, close');
  });

  test('pickPriorityObstacle prefers closest object ahead over closer object on side', () => {
    const best = pickPriorityObstacle([
      makeObstacleDet({ classId: 2, label: 'chair', friendlyName: 'chair', confidence: 0.95, box: { x1: 0, y1: 0, x2: 100, y2: 800 }, direction: 'left', distance: 'very close', heightRatio: 0.8, group: 'everyday' }),
      makeObstacleDet({ classId: 0, label: 'person', friendlyName: 'person', confidence: 0.85, box: { x1: 300, y1: 200, x2: 400, y2: 500 }, direction: 'ahead', distance: 'close', heightRatio: 0.3, group: 'hazard' }),
    ]);
    expect(best?.label).toBe('person');
    expect(formatObstacleAlert(best!)).toBe('Person ahead, close');
  });
});

// ─── ObstacleTracker — 2-of-4 confirmation ───────────────────────────────────

describe('ObstacleTracker — 2-of-4 temporal confirmation', () => {
  function makeTrackerDet(overrides: Partial<ObstacleDetection> = {}): ObstacleDetection {
    return makeObstacleDet(overrides);
  }

  test('object seen in frames 1 and 3 (IoU > 0.3, same class+dir) is confirmed', () => {
    const tracker = new ObstacleTracker(4, 2, 0.3);
    const det: ObstacleDetection = makeTrackerDet({ box: { x1: 100, y1: 100, x2: 200, y2: 300 } });

    tracker.pushFrame([det]);       // frame 1 — seen
    tracker.pushFrame([]);          // frame 2 — not seen
    tracker.pushFrame([det]);       // frame 3 — seen again
    // 4th is "current" passed to getConfirmed
    const confirmed = tracker.getConfirmed([det]);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0].classId).toBe(det.classId);
  });

  test('object seen in only 1 of last 4 frames is NOT confirmed', () => {
    const tracker = new ObstacleTracker(4, 2, 0.3);
    const det: ObstacleDetection = makeTrackerDet({ box: { x1: 100, y1: 100, x2: 200, y2: 300 } });

    tracker.pushFrame([]);
    tracker.pushFrame([]);
    tracker.pushFrame([det]);
    const confirmed = tracker.getConfirmed([det]);
    // det is in window once + current = 2 total hits → confirmed
    // Actually: minHits=2, hits from window=1, that IS >= 2? Let's check the logic.
    // hits only counts window matches; current is the det itself not counted in hits.
    // So hits=1 < minHits=2 → not confirmed.
    expect(confirmed).toHaveLength(0);
  });

  test('confirmed detection has averaged confidence', () => {
    const tracker = new ObstacleTracker(4, 2, 0.3);
    const det: ObstacleDetection = makeTrackerDet({ confidence: 0.8, box: { x1: 100, y1: 100, x2: 200, y2: 300 } });
    tracker.pushFrame([det]);
    tracker.pushFrame([det]);
    const detCurrent = { ...det, confidence: 0.9 };
    const confirmed = tracker.getConfirmed([detCurrent]);
    expect(confirmed).toHaveLength(1);
    // 2 window hits (0.8 each) + current 0.9 = (0.9 + 0.8 + 0.8) / 3 ≈ 0.833
    expect(confirmed[0].confidence).toBeCloseTo((0.9 + 0.8 + 0.8) / 3, 3);
  });

  test('reset clears window so nothing is confirmed afterwards', () => {
    const tracker = new ObstacleTracker(4, 2, 0.3);
    const det: ObstacleDetection = makeTrackerDet({ box: { x1: 100, y1: 100, x2: 200, y2: 300 } });
    tracker.pushFrame([det]);
    tracker.pushFrame([det]);
    tracker.reset();
    const confirmed = tracker.getConfirmed([det]);
    expect(confirmed).toHaveLength(0);
  });

  test('objects with low IoU (<0.3) are not matched across frames', () => {
    const tracker = new ObstacleTracker(4, 2, 0.3);
    const det1: ObstacleDetection = makeTrackerDet({ box: { x1: 0, y1: 0, x2: 100, y2: 100 } });
    const det2: ObstacleDetection = makeTrackerDet({ box: { x1: 500, y1: 500, x2: 600, y2: 600 } });
    tracker.pushFrame([det1]);
    tracker.pushFrame([det1]);
    // Current detection is det2 (far away from det1 — IoU ≈ 0)
    const confirmed = tracker.getConfirmed([det2]);
    expect(confirmed).toHaveLength(0);
  });
});

// ─── TfliteObstacleDetector ───────────────────────────────────────────────────

describe('TfliteObstacleDetector', () => {
  test('throws ObstacleModelLoadError when modelSource is null', async () => {
    const det = new TfliteObstacleDetector(null);
    await expect(det.load()).rejects.toThrow(ObstacleModelLoadError);
  });

  test('reloads model if NativeState was lost (accessing .inputs throws)', async () => {
    const { loadTensorflowModel } = require('react-native-fast-tflite');
    let alive = true;
    const model1 = {
      get inputs() {
        if (!alive) {
          throw new Error('Cannot get hybrid property HybridTfliteModelSpec.inputs - this does not have a NativeState');
        }
        return [{ shape: [1, 3, 320, 320] }];
      },
      run: jest.fn(async () => [makeDetectionTensor([])]),
    };
    const freshModel = {
      inputs: [{ shape: [1, 3, 320, 320] }],
      run: jest.fn(async () => [makeDetectionTensor([])]),
    };
    (loadTensorflowModel as jest.Mock)
      .mockResolvedValueOnce(model1)
      .mockResolvedValueOnce(freshModel);

    const det = new TfliteObstacleDetector(1);
    await det.load();
    expect(det.isLoaded()).toBe(true);

    // Simulate NativeState loss / disposal
    alive = false;
    expect(det.isLoaded()).toBe(false);

    // Calling load() again reloads freshModel
    await det.load();
    expect(det.isLoaded()).toBe(true);
    expect(loadTensorflowModel).toHaveBeenCalledTimes(2);
  });

  test('converts NHWC to NCHW when model input is [1, 3, 320, 320]', async () => {
    const { loadTensorflowModel } = require('react-native-fast-tflite');
    const runMock = jest.fn(async () => [makeDetectionTensor([[100, 40, 220, 280, 0.88, 0]])]);
    (loadTensorflowModel as jest.Mock).mockResolvedValueOnce({
      inputs: [{ shape: [1, 3, 320, 320] }],
      run: runMock,
    });

    const det = new TfliteObstacleDetector(1);
    await det.load();
    const res = await det.detect(makePayload({ frameWidth: 320, frameHeight: 320, cropY: 0, cropWidth: 320, cropHeight: 320 }));
    expect(runMock).toHaveBeenCalledTimes(2); // 1 warmup in load() + 1 in detect()
    expect(res).toHaveLength(1);
    expect(res[0].label).toBe('person');
  });
});

// ─── ObstacleModule — alerts, rate limit, suppression, stop, auto-stop ────────

describe('ObstacleModule — alerts, rate limit, suppression, stop, auto-stop, errors', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function makeMockCamera() {
    let handler: FrameStreamHandler | null = null;
    let stopCb: (() => void) | null = null;
    const cam = {
      ensurePermission: jest.fn(async () => true),
      setDebugLogger: jest.fn(),
      startFrameStream: jest.fn(async (onFrame: FrameStreamHandler, onStop?: () => void) => {
        handler = onFrame;
        stopCb = onStop ?? null;
      }),
      stopFrameStream: jest.fn(() => {
        handler = null;
        stopCb?.();
        stopCb = null;
      }),
      emitFrame: async (p: FrameStreamPayload = makePayload()) => {
        if (handler) await handler(p);
      },
    };
    return cam;
  }

  test('returns permission denied message when camera permission is denied', async () => {
    const cam = makeMockCamera();
    cam.ensurePermission.mockResolvedValueOnce(false);
    const mod = createObstacleModule({ camera: cam as unknown as CameraService });
    const res = await mod.handle({ transcript: 'detect objects', lang: 'en-IN' });
    expect(res[0].text).toBe('Camera permission is needed to detect obstacles.');
  });

  test('returns model load failure message and never crashes', async () => {
    const cam = makeMockCamera();
    const failingDetector: ObstacleDetector = {
      isLoaded: () => false,
      load: async () => {
        throw new ObstacleModelLoadError('broken');
      },
      detect: async () => [],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector: failingDetector,
    });
    const res = await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    expect(speakCue).toHaveBeenCalledWith('Obstacle detection is not available');
    expect(res[0].text).toBe('Obstacle detection is not available');
  });

  test('speaks "Scanning for obstacles." before camera starts (via speakCue)', async () => {
    const cam = makeMockCamera();
    const speakOrder: string[] = [];
    const detector: ObstacleDetector = { isLoaded: () => true, load: async () => {}, detect: async () => [] };
    const speakCue = jest.fn((t: string) => speakOrder.push(t));
    const mod = createObstacleModule({ camera: cam as unknown as CameraService, detector });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    expect(speakOrder[0]).toBe('Scanning for obstacles.');
  });

  test('hazard announced on distance bucket change, suppressed if same', async () => {
    const cam = makeMockCamera();
    let now = 1000;
    let nextDet: ObstacleDetection[] = [
      makeObstacleDet({ box: { x1: 300, y1: 100, x2: 400, y2: 500 }, distance: 'close', heightRatio: 0.31 }),
    ];
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => nextDet,
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
      now: () => now,
    });

    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });

    // Frame 1: tracker needs 2 hits — first frame is not confirmed yet (window empty)
    await cam.emitFrame();
    // Frame 2 (same person close, +10ms): now window has 1 frame, still need 2 hits
    now += 10;
    await cam.emitFrame();
    // Frame 3 (+10ms): window has 2 frames with same person → confirmed → speaks
    now += 10;
    await cam.emitFrame();

    const scanningIdx = (speakCue.mock.calls as string[][]).findIndex((c) => c[0] === 'Scanning for obstacles.');
    const hazardCalls = (speakCue.mock.calls as string[][]).filter((c) => c[0] !== 'Scanning for obstacles.');
    expect(hazardCalls.length).toBeGreaterThanOrEqual(1);
    expect(hazardCalls[0][0]).toContain('Person');
    expect(scanningIdx).toBe(0); // scanning was first

    // Frame 4: same distance — suppressed
    now += 10;
    const countBefore = speakCue.mock.calls.length;
    await cam.emitFrame();
    expect(speakCue.mock.calls.length).toBe(countBefore);

    // Frame 5: distance changes to very close, but within cooldown (2s) — suppressed
    now += 500;
    nextDet = [makeObstacleDet({ distance: 'very close', heightRatio: 0.6 })];
    await cam.emitFrame();
    expect(speakCue.mock.calls.length).toBe(countBefore);

    // Frame 6: past 2s cooldown, distance still very close — speaks again
    now += 2500;
    await cam.emitFrame();
    const hazardCalls2 = (speakCue.mock.calls as string[][]).filter((c) => c[0] !== 'Scanning for obstacles.');
    expect(hazardCalls2.length).toBeGreaterThan(1);
    expect(hazardCalls2[hazardCalls2.length - 1][0]).toContain('very close');
  });

  test('everyday item announced once per session', async () => {
    const cam = makeMockCamera();
    let now = 1000;
    const laptopDet: ObstacleDetection = makeObstacleDet({
      classId: 74, label: 'laptop', friendlyName: 'laptop', group: 'everyday',
      box: { x1: 100, y1: 100, x2: 300, y2: 300 }, direction: 'ahead', distance: 'close',
    });
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [laptopDet],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({ camera: cam as unknown as CameraService, detector, now: () => now });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });

    // Need 2 frames in window + current for confirmation
    await cam.emitFrame(); now += 10;
    await cam.emitFrame(); now += 2100; // past 2s everyday interval
    await cam.emitFrame();

    const everydayCalls = (speakCue.mock.calls as string[][]).filter(
      (c) => c[0] !== 'Scanning for obstacles.' && c[0].toLowerCase().includes('laptop')
    );
    expect(everydayCalls.length).toBeGreaterThanOrEqual(1);

    // Announce again — should be suppressed (already in announcedEveryday set)
    now += 3000;
    await cam.emitFrame();
    const everydayCalls2 = (speakCue.mock.calls as string[][]).filter(
      (c) => c[0] !== 'Scanning for obstacles.' && c[0].toLowerCase().includes('laptop')
    );
    expect(everydayCalls2.length).toBe(everydayCalls.length);
  });

  test('speaks "Path looks clear" only on explicit user request when no obstacles confirmed', async () => {
    const cam = makeMockCamera();
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
    });

    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    await cam.emitFrame();
    expect(speakCue).not.toHaveBeenCalledWith('Path looks clear');

    await mod.handle({ transcript: 'is the path clear', lang: 'en-IN', speakCue });
    await cam.emitFrame();
    expect(speakCue).toHaveBeenCalledWith('Path looks clear');
  });

  test('stop ends the scan and releases the camera', async () => {
    const cam = makeMockCamera();
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [
        makeObstacleDet({ classId: 2, label: 'chair', friendlyName: 'chair', group: 'everyday', box: { x1: 10, y1: 10, x2: 100, y2: 150 }, direction: 'left', distance: 'far', heightRatio: 0.1 }),
      ],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
    });

    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    cam.stopFrameStream();
    await cam.emitFrame();
    // After stop, no detection alerts (scanning=false guard)
    const hazardCalls = (speakCue.mock.calls as string[][]).filter(
      (c) => c[0] !== 'Scanning for obstacles.'
    );
    expect(hazardCalls.length).toBe(0);
  });

  test('same label+direction+distance does not repeat within 6s even if distance/another object changes', async () => {
    const cam = makeMockCamera();
    let now = 1000;
    let nextDet: ObstacleDetection[] = [
      makeObstacleDet({
        classId: 11,
        label: 'desk',
        friendlyName: 'table',
        group: 'hazard',
        box: { x1: 200, y1: 100, x2: 400, y2: 700 },
        direction: 'ahead',
        distance: 'very close',
        heightRatio: 0.5,
      }),
    ];
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => nextDet,
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({ camera: cam as unknown as CameraService, detector, now: () => now });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });

    // Confirm desk -> "Table ahead, very close" at HIGH priority
    await cam.emitFrame(); now += 10;
    await cam.emitFrame(); now += 10;
    await cam.emitFrame();
    expect(speakCue).toHaveBeenCalledWith('Table ahead, very close', 'HIGH', expect.any(Object));

    const countAtFirst = speakCue.mock.calls.length;

    // 2.5s later: even if another object briefly appeared or dining table (30) is seen as 'table',
    // "Table ahead, very close" must NOT repeat within 10s
    now += 2500;
    nextDet = [
      makeObstacleDet({
        classId: 30,
        label: 'dining table',
        friendlyName: 'table',
        group: 'hazard',
        box: { x1: 200, y1: 100, x2: 400, y2: 700 },
        direction: 'ahead',
        distance: 'very close',
        heightRatio: 0.5,
      }),
    ];
    await cam.emitFrame();
    await cam.emitFrame();
    await cam.emitFrame();
    expect(speakCue.mock.calls.length).toBe(countAtFirst);

    // After 10s from first alert, it may repeat if still present
    now += 8000; // total > 10s
    await cam.emitFrame();
    expect(speakCue.mock.calls.length).toBe(countAtFirst + 1);
  });

  test('noise classes like bed/pillow/lamp are never announced automatically', async () => {
    const cam = makeMockCamera();
    let now = 1000;
    const bedDet: ObstacleDetection = makeObstacleDet({
      classId: 49, label: 'bed', friendlyName: 'bed', group: 'everyday',
      box: { x1: 100, y1: 100, x2: 300, y2: 300 }, direction: 'ahead', distance: 'close',
    });
    const detector: ObstacleDetector = { isLoaded: () => true, load: async () => {}, detect: async () => [bedDet] };
    const speakCue = jest.fn();
    const mod = createObstacleModule({ camera: cam as unknown as CameraService, detector, now: () => now });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });

    await cam.emitFrame(); now += 10;
    await cam.emitFrame(); now += 2500;
    await cam.emitFrame();

    const bedCalls = (speakCue.mock.calls as string[][]).filter(
      (c) => c[0].toLowerCase().includes('bed')
    );
    expect(bedCalls).toHaveLength(0);
  });

  test('if detector throws during frame (e.g. NativeState), stops scan, releases camera, and speaks failure message', async () => {
    const cam = makeMockCamera();
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => {
        throw new Error('Cannot get hybrid property HybridTfliteModelSpec.outputs - this does not have a NativeState');
      },
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({ camera: cam as unknown as CameraService, detector });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    await cam.emitFrame();

    expect(cam.stopFrameStream).toHaveBeenCalled();
    expect(speakCue).toHaveBeenCalledWith('Obstacle detection failed. Please try again.', 'HIGH');
  });

  test('auto-stops after 60 seconds with spoken message', async () => {
    const cam = makeMockCamera();
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
      autoStopMs: 60000,
    });

    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    jest.advanceTimersByTime(60000);
    expect(cam.stopFrameStream).toHaveBeenCalled();
    expect(speakCue).toHaveBeenCalledWith('Obstacle scan stopped after 60 seconds.');
  });

  test('large surface distance uses bottom edge + height and suppresses repeat for 10s', async () => {
    const { getDistanceBucket } = require('../src/modules/obstacle/obstacleUtils');
    // Desk filling 60% height with bottom at 75% -> 'close' (not 'very close')
    expect(getDistanceBucket({ x1: 20, y1: 15, x2: 300, y2: 75 }, 100, 11)).toBe('close');
    // Desk reaching bottom (92%) AND tall (70%) -> 'very close'
    expect(getDistanceBucket({ x1: 20, y1: 22, x2: 300, y2: 92 }, 100, 11)).toBe('very close');

    let now = 1000;
    const cam = makeMockCamera();
    const deskDet = {
      classId: 11,
      label: 'desk',
      friendlyName: 'table',
      confidence: 0.7,
      box: { x1: 20, y1: 15, x2: 300, y2: 75 },
      direction: 'ahead' as const,
      distance: 'close' as const,
      heightRatio: 0.6,
      group: 'hazard' as const,
    };
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [deskDet],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
      now: () => now,
    });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    speakCue.mockClear();

    // 3 frames for 2-of-4 confirmation
    await cam.emitFrame();
    now += 300;
    await cam.emitFrame();
    now += 300;
    await cam.emitFrame();
    expect(speakCue).toHaveBeenCalledWith('Table ahead, close', 'HIGH', expect.any(Object));
    speakCue.mockClear();

    // 7s later (< 10s) -> suppressed even though > 6s
    now += 7000;
    await cam.emitFrame();
    expect(speakCue).not.toHaveBeenCalled();

    // 10.5s after first alert -> allowed again
    now += 3500;
    await cam.emitFrame();
    expect(speakCue).toHaveBeenCalledWith('Table ahead, close', 'HIGH', expect.any(Object));
  });

  test('person/animal prioritizes ahead of other hazards in pickPriorityObstacle and SpeechArbiter', () => {
    const { pickPriorityObstacle } = require('../src/modules/obstacle/obstacleUtils');
    const { SpeechArbiter } = require('../src/core/SpeechArbiter');

    const chair = {
      classId: 2,
      label: 'chair',
      friendlyName: 'chair',
      confidence: 0.9,
      box: { x1: 100, y1: 100, x2: 200, y2: 280 },
      direction: 'ahead' as const,
      distance: 'very close' as const,
      heightRatio: 0.6,
      group: 'hazard' as const,
    };
    const person = {
      classId: 0,
      label: 'person',
      friendlyName: 'person',
      confidence: 0.7,
      box: { x1: 10, y1: 100, x2: 80, y2: 220 },
      direction: 'left' as const,
      distance: 'close' as const,
      heightRatio: 0.35,
      group: 'hazard' as const,
    };
    expect(pickPriorityObstacle([chair, person])?.classId).toBe(0);

    const spoken: string[] = [];
    const arbiter = new SpeechArbiter({ onSpeak: (m: { text: string }) => spoken.push(m.text) });
    arbiter.enqueue({ text: 'Scanning', priority: 'HIGH', subPriority: 0 }, 1000);
    arbiter.enqueue({ text: 'Chair ahead, close', priority: 'HIGH', subPriority: 0 }, 1000);
    arbiter.enqueue({ text: 'Person left, close', priority: 'HIGH', subPriority: 1 }, 1000);
    arbiter.onSpeechEnd(1001);
    expect(spoken[1]).toBe('Person left, close');
  });

  test('find mode parses queries, ignores other objects, stops on >=0.6 match, handles <0.6 and not-found', async () => {
    const { parseFindQuery } = require('../src/modules/obstacle/obstacleUtils');
    expect(parseFindQuery('find my phone')).toMatchObject({ targetName: 'phone', classIds: [77, 104] });
    expect(parseFindQuery('is there a bottle on the table')).toMatchObject({
      targetName: 'bottle',
      classIds: [5],
      surfaceHint: 'table',
    });
    expect(parseFindQuery('find specs')).toMatchObject({ targetName: 'specs', classIds: [9] });
    expect(parseFindQuery('find my cable')).toMatchObject({
      targetName: 'cable',
      classIds: null,
      closestSupported: 'extension cord',
    });

    // Unsupported object -> immediate reply, no camera stream
    const cam0 = makeMockCamera();
    const det0: ObstacleDetector = { isLoaded: () => true, load: async () => {}, detect: async () => [] };
    const speak0 = jest.fn();
    const mod0 = createObstacleModule({ camera: cam0 as unknown as CameraService, detector: det0 });
    await mod0.handle({ transcript: 'find my cable', lang: 'en-IN', speakCue: speak0 });
    expect(cam0.startFrameStream).not.toHaveBeenCalled();
    expect(speak0).toHaveBeenCalledWith(
      "I can't detect cable, the closest I can find is extension cord",
      'HIGH'
    );

    // Confident match (>= 0.6) overlapping table -> stops immediately & ignores person
    const cam1 = makeMockCamera();
    const det1: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [
        {
          classId: 0,
          label: 'person',
          friendlyName: 'person',
          confidence: 0.95,
          box: { x1: 0, y1: 0, x2: 100, y2: 300 },
          direction: 'left',
          distance: 'very close',
          heightRatio: 0.9,
          group: 'hazard',
        },
        {
          classId: 11,
          label: 'desk',
          friendlyName: 'table',
          confidence: 0.8,
          box: { x1: 100, y1: 120, x2: 260, y2: 280 },
          direction: 'ahead',
          distance: 'close',
          heightRatio: 0.5,
          group: 'hazard',
        },
        {
          classId: 5,
          label: 'bottle',
          friendlyName: 'bottle',
          confidence: 0.75,
          box: { x1: 140, y1: 140, x2: 180, y2: 240 },
          direction: 'ahead',
          distance: 'close',
          heightRatio: 0.3,
          group: 'everyday',
        },
      ],
    };
    const speak1 = jest.fn();
    const mod1 = createObstacleModule({ camera: cam1 as unknown as CameraService, detector: det1 });
    await mod1.handle({ transcript: 'is there a bottle on the table', lang: 'en-IN', speakCue: speak1 });
    speak1.mockClear();
    await cam1.emitFrame();
    expect(cam1.stopFrameStream).toHaveBeenCalled();
    expect(speak1).toHaveBeenCalledWith('Bottle ahead, close on the table', 'HIGH', expect.any(Object));
    expect(speak1).toHaveBeenCalledTimes(1);

    // Low-confidence (< 0.6) -> waits 15s then says "I think I see ..."
    const cam2 = makeMockCamera();
    const det2: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [
        {
          classId: 77,
          label: 'cell phone',
          friendlyName: 'phone',
          confidence: 0.45,
          box: { x1: 220, y1: 150, x2: 260, y2: 200 },
          direction: 'right',
          distance: 'far',
          heightRatio: 0.15,
          group: 'everyday',
        },
      ],
    };
    const speak2 = jest.fn();
    const mod2 = createObstacleModule({ camera: cam2 as unknown as CameraService, detector: det2 });
    await mod2.handle({ transcript: 'find my phone', lang: 'en-IN', speakCue: speak2 });
    speak2.mockClear();
    await cam2.emitFrame();
    expect(cam2.stopFrameStream).not.toHaveBeenCalled();
    jest.advanceTimersByTime(15000);
    expect(cam2.stopFrameStream).toHaveBeenCalled();
    expect(speak2).toHaveBeenCalledWith('I think I see phone right', 'HIGH', expect.any(Object));

    // Not found -> says "I couldn't find ..."
    const cam3 = makeMockCamera();
    const det3: ObstacleDetector = { isLoaded: () => true, load: async () => {}, detect: async () => [] };
    const speak3 = jest.fn();
    const mod3 = createObstacleModule({ camera: cam3 as unknown as CameraService, detector: det3 });
    await mod3.handle({ transcript: 'find my keys', lang: 'en-IN', speakCue: speak3 });
    speak3.mockClear();
    jest.advanceTimersByTime(15000);
    expect(speak3).toHaveBeenCalledWith("I couldn't find keys, try moving the camera.", 'HIGH');
  });

  test('plant and pillow announce in normal scan as everyday; lamp stays silent', async () => {
    let now = 1000;
    const cam = makeMockCamera();
    const plantDet = {
      classId: 20,
      label: 'potted plant',
      friendlyName: 'plant',
      confidence: 0.65,
      box: { x1: 120, y1: 100, x2: 190, y2: 200 },
      direction: 'ahead' as const,
      distance: 'close' as const,
      heightRatio: 0.3,
      group: 'everyday' as const,
    };
    const lampDet = {
      classId: 4,
      label: 'lamp',
      friendlyName: 'lamp',
      confidence: 0.85,
      box: { x1: 10, y1: 10, x2: 50, y2: 90 },
      direction: 'left' as const,
      distance: 'close' as const,
      heightRatio: 0.25,
      group: 'everyday' as const,
    };
    const detector: ObstacleDetector = {
      isLoaded: () => true,
      load: async () => {},
      detect: async () => [lampDet, plantDet],
    };
    const speakCue = jest.fn();
    const mod = createObstacleModule({
      camera: cam as unknown as CameraService,
      detector,
      now: () => now,
    });
    await mod.handle({ transcript: 'detect objects', lang: 'en-IN', speakCue });
    speakCue.mockClear();

    await cam.emitFrame();
    now += 300;
    await cam.emitFrame();
    now += 300;
    await cam.emitFrame();

    expect(speakCue).toHaveBeenCalledWith('Plant ahead, close', 'NORMAL', expect.any(Object));
    expect(speakCue).not.toHaveBeenCalledWith(expect.stringContaining('Lamp'), expect.anything(), expect.anything());
  });
});
