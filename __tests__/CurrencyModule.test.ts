import { Camera } from 'expo-camera';
import { CameraService } from '../src/core/CameraService';
import {
  CurrencyClassifier,
  MockCurrencyClassifier,
  ModelLoadError,
  TfliteCurrencyClassifier,
  parseLabels,
  rgbaToRgbFloat32,
  rgbaToRgbUint8,
} from '../src/modules/currency/CurrencyClassifier';
import { CURRENCY_PIXEL_SCALE, createCurrencyModule } from '../src/modules/CurrencyModule';
import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { VoiceController } from '../src/core/VoiceController';
import Tts from 'react-native-tts';

const speechListeners: Record<string, Array<(payload?: unknown) => void>> = {};
const ttsListeners: Record<string, Array<(...args: unknown[]) => void>> = {};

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

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async () => ({ base64: '' })),
  SaveFormat: { JPEG: 'jpeg' },
}));

jest.mock('jpeg-js', () => ({
  decode: jest.fn(() => ({ width: 2, height: 2, data: new Uint8Array(16) })),
}));

jest.mock('react-native-fast-tflite', () => ({
  loadTensorflowModel: jest.fn(),
}));

jest.mock('../src/ui/feedback', () => ({
  playBeepAndHaptic: jest.fn(async () => {}),
}));

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn(() => true),
    getSpeechRecognitionServices: jest.fn(() => ['com.google.android.tts']),
    getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
    requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
    addListener: jest.fn((event: string, cb: (payload?: unknown) => void) => {
      if (!speechListeners[event]) speechListeners[event] = [];
      speechListeners[event].push(cb);
      return {
        remove: () => {
          speechListeners[event] = (speechListeners[event] || []).filter((fn) => fn !== cb);
        },
      };
    }),
  },
}));

jest.mock('react-native-tts', () => ({
  __esModule: true,
  default: {
    getInitStatus: jest.fn(async () => 'success'),
    setDefaultLanguage: jest.fn(async () => 'success'),
    speak: jest.fn(() => 'utt-1'),
    stop: jest.fn(async () => true),
    addEventListener: jest.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (!ttsListeners[event]) ttsListeners[event] = [];
      ttsListeners[event].push(cb);
      return {
        remove: () => {
          ttsListeners[event] = (ttsListeners[event] || []).filter((fn) => fn !== cb);
        },
      };
    }),
  },
}));

function emitSpeechEvent(event: string, payload?: unknown): void {
  for (const cb of speechListeners[event] || []) cb(payload);
}

function emitTtsEvent(event: string): void {
  for (const cb of ttsListeners[event] || []) cb();
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
}

describe('CurrencyClassifier helpers & implementations', () => {
  test('rgbaToRgbUint8 strips alpha channel cleanly', () => {
    const rgba = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]);
    const rgb = rgbaToRgbUint8(rgba, 2);
    expect(Array.from(rgb)).toEqual([10, 20, 30, 40, 50, 60]);
  });

  test('parseLabels trims and filters blank lines', () => {
    expect(parseLabels('10\n20\r\n\n500 \n')).toEqual(['10', '20', '500']);
  });

  test('TfliteCurrencyClassifier throws ModelLoadError when modelSource is null', async () => {
    const clf = new TfliteCurrencyClassifier(null);
    expect(clf.isLoaded()).toBe(false);
    await expect(clf.load()).rejects.toBeInstanceOf(ModelLoadError);
  });

  test('MockCurrencyClassifier loads and returns configured prediction', async () => {
    const clf = new MockCurrencyClassifier({ label: '200', confidence: 0.91 });
    expect(clf.isLoaded()).toBe(false);
    await clf.load();
    expect(clf.isLoaded()).toBe(true);
    await expect(clf.classify(new Uint8Array(12))).resolves.toEqual({
      label: '200',
      confidence: 0.91,
    });
  });
});

describe('CurrencyModule — denominations, confidence bands, errors', () => {
  let cam: CameraService;
  const dummyPreprocess = jest.fn(async () => new Uint8Array(224 * 224 * 3));

  beforeEach(() => {
    jest.clearAllMocks();
    cam = new CameraService();
    cam.attachCameraRef({
      takePictureAsync: jest.fn(async () => ({
        uri: 'file://note.jpg',
        width: 1080,
        height: 1920,
      })),
    });
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  });

  const denominations = ['10', '20', '50', '100', '200', '500', '2000'];

  test.each(denominations)(
    'high confidence (>= 0.8) for %s rupee note speaks exact denomination in en-IN',
    async (denom) => {
      const mod = createCurrencyModule({
        camera: cam,
        classifier: new MockCurrencyClassifier({ label: denom, confidence: 0.92 }),
        preprocess: dummyPreprocess,
      });

      const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
      expect(res).toHaveLength(1);
      expect(res[0].text).toBe(`This is a ${denom} rupee note`);
      expect(res[0].lang).toBe('en-IN');
    }
  );

  test('speaks "Hold the note flat in front of the camera" cue before capture', async () => {
    const speakCue = jest.fn();
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '500', confidence: 0.9 }),
      preprocess: dummyPreprocess,
    });

    await mod.handle({ transcript: 'check currency', lang: 'en-IN', speakCue });
    expect(speakCue).toHaveBeenCalledWith('Hold the note flat in front of the camera');
  });

  test('mid confidence (0.5 .. 0.8) asks user to try again to confirm', async () => {
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '500', confidence: 0.65 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe('I think this is a 500 rupee note. Please try again to confirm');
    expect(res[0].lang).toBe('en-IN');
  });

  test('boundary confidence 0.50 uses mid-confidence message', async () => {
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '100', confidence: 0.5 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe('I think this is a 100 rupee note. Please try again to confirm');
  });

  test('boundary confidence 0.80 uses high-confidence message', async () => {
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '200', confidence: 0.8 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe('This is a 200 rupee note');
  });

  test('low confidence (< 0.5) speaks hold-flat-in-good-light fallback', async () => {
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '500', confidence: 0.32 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe("I couldn't recognize the note. Hold it flat in good light");
    expect(res[0].lang).toBe('en-IN');
  });

  test('non-INR / unknown label with confidence >= 0.5 speaks not an Indian rupee note', async () => {
    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: 'unknown_object', confidence: 0.95 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe("This doesn't look like an Indian rupee note");
  });

  test('model load failure speaks clear message and never crashes', async () => {
    const failingClassifier: CurrencyClassifier = {
      isLoaded: () => false,
      load: async () => {
        throw new ModelLoadError('Missing currency.tflite');
      },
      classify: async () => ({ label: '10', confidence: 0 }),
    };

    const mod = createCurrencyModule({
      camera: cam,
      classifier: failingClassifier,
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe('Currency model is not installed or failed to load.');
    expect(res[0].priority).toBe('HIGH');
  });

  test('camera permission denied speaks clear message', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });
    (Camera.requestCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });

    const mod = createCurrencyModule({
      camera: cam,
      classifier: new MockCurrencyClassifier({ label: '500', confidence: 0.9 }),
      preprocess: dummyPreprocess,
    });

    const res = await mod.handle({ transcript: 'check currency', lang: 'en-IN' });
    expect(res[0].text).toBe('Camera permission is needed to check currency.');
    expect(res[0].priority).toBe('HIGH');
  });
});

describe('CurrencyModule + VoiceController integration (repeat & stop)', () => {
  let registry: ModuleRegistry;
  let controller: VoiceController;
  let cam: CameraService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    for (const k of Object.keys(speechListeners)) delete speechListeners[k];
    for (const k of Object.keys(ttsListeners)) delete ttsListeners[k];

    cam = new CameraService();
    cam.attachCameraRef({
      takePictureAsync: jest.fn(async () => ({
        uri: 'file://note.jpg',
        width: 1080,
        height: 1920,
      })),
    });
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });

    registry = new ModuleRegistry();
    registry.register(
      createCurrencyModule({
        camera: cam,
        classifier: new MockCurrencyClassifier({ label: '500', confidence: 0.95 }),
        preprocess: async () => new Uint8Array(224 * 224 * 3),
      })
    );
    controller = new VoiceController(registry);
  });

  afterEach(() => {
    controller.destroy();
    jest.useRealTimers();
  });

  test('repeat replays the last currency result', async () => {
    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'check currency', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(Tts.speak).toHaveBeenCalledWith('Hold the note flat in front of the camera');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('This is a 500 rupee note');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');

    (Tts.speak as jest.Mock).mockClear();
    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'repeat', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(Tts.speak).toHaveBeenCalledWith('This is a 500 rupee note');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('stop during currency reading cancels speech and releases camera', async () => {
    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'check currency', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');

    await controller.handleMicButtonPress();
    await flushMicrotasks();

    expect(Tts.stop).toHaveBeenCalled();
    expect(controller.getState()).toBe('IDLE');
  });
});

describe('Real TFLite currency model wiring', () => {
  test('rgbaToRgbFloat32 scales 0..255 RGBA to [0, 1] Float32 RGB', () => {
    const rgba = new Uint8Array([255, 0, 128, 255]);
    const rgb = rgbaToRgbFloat32(rgba, 1, CURRENCY_PIXEL_SCALE);
    expect(rgb).toBeInstanceOf(Float32Array);
    expect(rgb.length).toBe(3);
    expect(rgb[0]).toBeCloseTo(1, 5);
    expect(rgb[1]).toBeCloseTo(0, 5);
    expect(rgb[2]).toBeCloseTo(128 / 255, 5);
  });

  test('TfliteCurrencyClassifier loads default 104 labels and returns top-3 predictions', async () => {
    const { loadTensorflowModel } = require('react-native-fast-tflite');
    const probs = new Float32Array(104);
    probs[42] = 0.85; // INR_500
    probs[39] = 0.10; // INR_2000
    probs[38] = 0.03; // INR_200
    (loadTensorflowModel as jest.Mock).mockResolvedValueOnce({
      run: jest.fn(async () => [probs.buffer]),
    });

    const clf = new TfliteCurrencyClassifier();
    await clf.load();
    expect(clf.isLoaded()).toBe(true);

    const pred = await clf.classify(new Float32Array(224 * 224 * 3));
    expect(pred.label).toBe('INR_500');
    expect(pred.confidence).toBeCloseTo(0.85, 5);
    expect(pred.topK).toHaveLength(3);
    expect(pred.topK?.[0].label).toBe('INR_500');
    expect(pred.topK?.[1].label).toBe('INR_2000');
    expect(pred.topK?.[2].label).toBe('INR_200');
  });

  test('CurrencyModule maps INR_500 and logs top-3 via logDebug', async () => {
    const cam = {
      capturePhoto: jest.fn(async () => ({
        uri: 'file:///note.jpg',
        width: 224,
        height: 224,
        timestamp: 1,
      })),
    } as unknown as CameraService;
    const classifier: CurrencyClassifier = {
      isLoaded: () => true,
      load: async () => {},
      classify: async () => ({
        label: 'INR_500',
        confidence: 0.91,
        topK: [
          { label: 'INR_500', confidence: 0.91 },
          { label: 'INR_200', confidence: 0.05 },
          { label: 'INR_100', confidence: 0.02 },
        ],
      }),
    };
    const logDebug = jest.fn();
    const mod = createCurrencyModule({
      camera: cam,
      classifier,
      preprocess: async () => new Float32Array(224 * 224 * 3),
    });

    const res = await mod.handle({
      transcript: 'check currency',
      lang: 'en-IN',
      logDebug,
    });

    expect(res[0].text).toBe('This is a 500 rupee note');
    expect(logDebug).toHaveBeenCalledWith(
      'CURRENCY_TOP3: INR_500:0.910, INR_200:0.050, INR_100:0.020'
    );
  });

  test.each([
    ['USD_20', 0.85, "This doesn't look like an Indian rupee note"],
    ['EUR_50', 0.55, "This doesn't look like an Indian rupee note"],
    ['USD_20', 0.35, "I couldn't recognize the note. Hold it flat in good light"],
    ['INR_500', 0.45, "I couldn't recognize the note. Hold it flat in good light"],
    ['INR_500', 0.9, 'This is a 500 rupee note'],
    ['INR_500', 0.6, 'I think this is a 500 rupee note. Please try again to confirm'],
    ['INR_1000', 0.88, 'This looks like an old 1000 rupee note, which is no longer valid'],
    ['INR_1000', 0.62, 'This looks like an old 1000 rupee note, which is no longer valid'],
    ['INR_1', 0.9, 'This is a 1 rupee note'],
    ['INR_5', 0.9, 'This is a 5 rupee note'],
  ])(
    'CurrencyModule decision logic: %s @ %s -> "%s"',
    async (label, confidence, expectedText) => {
      const cam = {
        capturePhoto: jest.fn(async () => ({
          uri: 'file:///note.jpg',
          width: 224,
          height: 224,
          timestamp: 1,
        })),
      } as unknown as CameraService;
      const classifier: CurrencyClassifier = {
        isLoaded: () => true,
        load: async () => {},
        classify: async () => ({
          label,
          confidence,
          topK: [{ label, confidence }],
        }),
      };
      const mod = createCurrencyModule({
        camera: cam,
        classifier,
        preprocess: async () => new Float32Array(224 * 224 * 3),
      });

      const res = await mod.handle({
        transcript: 'check currency',
        lang: 'en-IN',
      });

      expect(res[0].text).toBe(expectedText);
    }
  );
});
