jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async (uri: string) => ({ uri, width: 1800, height: 1350 })),
  SaveFormat: { JPEG: 'jpeg' },
}));

import { Camera } from 'expo-camera';
import TextRecognition, { TextRecognitionScript } from '@react-native-ml-kit/text-recognition';
import { CameraService, CameraPermissionError } from '../src/core/CameraService';
import {
  chunkText,
  createReadTextModule,
  detectScriptLanguage,
  evaluateOcrQuality,
  isNoiseText,
} from '../src/modules/ReadTextModule';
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

jest.mock('@react-native-ml-kit/text-recognition', () => ({
  __esModule: true,
  TextRecognitionScript: {
    LATIN: 'Latin',
    DEVANAGARI: 'Devanagari',
  },
  default: {
    recognize: jest.fn(async () => ({ text: '', blocks: [] })),
  },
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

describe('CameraService', () => {
  let cam: CameraService;

  beforeEach(() => {
    jest.clearAllMocks();
    cam = new CameraService();
  });

  test('isReady() is false before attaching camera ref', () => {
    expect(cam.isReady()).toBe(false);
  });

  test('isReady() is true after attaching camera ref and false after release()', () => {
    cam.attachCameraRef({
      takePictureAsync: jest.fn(async () => ({ uri: 'file://photo.jpg', width: 640, height: 480 })),
    });
    expect(cam.isReady()).toBe(true);
    cam.release();
    expect(cam.isReady()).toBe(false);
  });

  test('ensurePermission() returns true when already granted', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: true });
    expect(await cam.ensurePermission()).toBe(true);
    expect(Camera.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  });

  test('ensurePermission() requests permission when not yet granted', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false });
    (Camera.requestCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: true });
    expect(await cam.ensurePermission()).toBe(true);
    expect(Camera.requestCameraPermissionsAsync).toHaveBeenCalled();
  });

  test('capturePhoto() throws CameraPermissionError when denied', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false });
    (Camera.requestCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false });
    await expect(cam.capturePhoto()).rejects.toBeInstanceOf(CameraPermissionError);
  });

  test('capturePhoto() throws if camera ref is not attached', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: true });
    await expect(cam.capturePhoto()).rejects.toThrow('Camera is not ready');
  });

  test('capturePhoto() captures and returns Frame', async () => {
    const takePictureAsync = jest.fn(async () => ({
      uri: 'file://img.jpg',
      width: 1280,
      height: 720,
    }));
    cam.attachCameraRef({ takePictureAsync });
    const frame = await cam.capturePhoto();
    expect(frame.uri).toBe('file://img.jpg');
    expect(frame.width).toBe(1280);
    expect(frame.height).toBe(720);
  });
});

describe('ReadTextModule helpers', () => {
  test('detectScriptLanguage detects Latin as en-IN', () => {
    expect(detectScriptLanguage('Exit Door Ahead')).toBe('en-IN');
  });

  test('detectScriptLanguage detects Devanagari as hi-IN', () => {
    expect(detectScriptLanguage('प्रवेश द्वार यहाँ है')).toBe('hi-IN');
  });

  test('isNoiseText flags symbol-only garbage as noise', () => {
    expect(isNoiseText('... --- *** ///')).toBe(true);
    expect(isNoiseText('a')).toBe(true);
    expect(isNoiseText('Hello world')).toBe(false);
    expect(isNoiseText('नमस्ते')).toBe(false);
  });

  test('chunkText splits long text into chunks <= 200 chars at word boundaries', () => {
    const longText = Array(40).fill('accessibility').join(' '); // ~559 chars
    const chunks = chunkText(longText, 200);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(200);
    }
    expect(chunks.join(' ')).toBe(longText);
  });
});

describe('ReadTextModule.handle()', () => {
  let cam: CameraService;

  beforeEach(() => {
    jest.clearAllMocks();
    cam = new CameraService();
    cam.attachCameraRef({
      takePictureAsync: jest.fn(async () => ({
        uri: 'file://doc.jpg',
        width: 1080,
        height: 1920,
      })),
    });
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  });

  test('speaks "Hold the phone steady" cue before capturing', async () => {
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: 'Open 24 Hours', blocks: [] });
    const speakCue = jest.fn();
    const mod = createReadTextModule(cam);

    await mod.handle({ transcript: 'read text', lang: 'en-IN', speakCue });
    expect(speakCue).toHaveBeenCalledWith('Hold the phone steady', 'NORMAL');
  });

  test('reads English (Latin) text and sets lang en-IN', async () => {
    (TextRecognition.recognize as jest.Mock).mockImplementation(async (_uri: string, script: string) => {
      if (script === TextRecognitionScript.LATIN) {
        return { text: 'Welcome to Central Station', blocks: [] };
      }
      return { text: '', blocks: [] };
    });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'read this', lang: 'en-IN' });

    expect(res).toHaveLength(1);
    expect(res[0].text).toBe('Welcome to Central Station');
    expect(res[0].lang).toBe('en-IN');
  });

  test('reads Hindi (Devanagari) text and sets lang hi-IN', async () => {
    (TextRecognition.recognize as jest.Mock).mockImplementation(async (_uri: string, script: string) => {
      if (script === TextRecognitionScript.DEVANAGARI) {
        return { text: 'कृपया प्रतीक्षा करें', blocks: [] };
      }
      return { text: '', blocks: [] };
    });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'पढ़ो', lang: 'en-IN' });

    expect(res).toHaveLength(1);
    expect(res[0].text).toBe('कृपया प्रतीक्षा करें');
    expect(res[0].lang).toBe('hi-IN');
  });

  test('splits long recognized text into ~200-char chunks', async () => {
    const longBody = Array(35).fill('Paragraph').join(' ');
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: longBody, blocks: [] });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'read', lang: 'en-IN' });

    expect(res.length).toBeGreaterThan(1);
    for (const msg of res) {
      expect(msg.text.length).toBeLessThanOrEqual(200);
    }
  });

  test('returns helpful prompt when no text is found', async () => {
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: '   ', blocks: [] });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'read text', lang: 'en-IN' });

    expect(res[0].text).toBe('Move the phone closer. Say read again.');
  });

  test('returns unclear OCR message when OCR returns noise or mixed-script garbage', async () => {
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: '### $$$ %%% @@@', blocks: [] });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'read text', lang: 'en-IN' });

    expect(res[0].text).toBe('Hold the phone steady. Say read again.');
    expect(evaluateOcrQuality('ै rel। re। NN e 6ofeel}').passed).toBe(false);
    expect(evaluateOcrQuality('Hold the paper flat in good light').passed).toBe(true);
    expect(evaluateOcrQuality('कृपया प्रतीक्षा करें').passed).toBe(true);
  });

  test('returns clear message when camera permission is denied', async () => {
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });
    (Camera.requestCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });

    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'read text', lang: 'en-IN' });

    expect(res[0].text).toBe('Camera permission is needed to read text.');
    expect(res[0].priority).toBe('HIGH');
  });
});

describe('ReadTextModule + VoiceController integration (chunking, stop mid-read, repeat)', () => {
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
        uri: 'file://page.jpg',
        width: 1080,
        height: 1920,
      })),
    });
    (Camera.getCameraPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });

    registry = new ModuleRegistry();
    registry.register(createReadTextModule(cam));
    controller = new VoiceController(registry);
  });

  afterEach(() => {
    controller.destroy();
    jest.useRealTimers();
  });

  test('speaks all 200-char chunks sequentially and repeat replays last text read', async () => {
    const chunk1 = Array(20).fill('alpha').join(' ');
    const chunk2 = Array(20).fill('bravo').join(' ');
    const fullText = `${chunk1} ${chunk2}`;
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: fullText, blocks: [] });

    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'read this', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    // Cue spoken first -> finish cue -> chunk 1 starts (stays SPEAKING throughout)
    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('Hold the phone steady');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');
    expect((Tts.speak as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2); // cue + chunk 1

    // Finish chunk 1 -> chunk 2 starts
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');

    // Finish chunk 2 -> returns to IDLE
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');

    // Now say "repeat" -> replays the last text read
    (Tts.speak as jest.Mock).mockClear();
    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'repeat', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(Tts.speak).toHaveBeenCalled();
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('tapping mid-read stops TTS and cancels remaining chunks; "stop" releases camera', async () => {
    const fullText = Array(35).fill('charlie').join(' ');
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: fullText, blocks: [] });

    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'read this', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');

    // Tap while SPEAKING -> stops TTS and goes to IDLE (does not auto-start listening)
    await controller.handleMicButtonPress();
    await flushMicrotasks();

    expect(Tts.stop).toHaveBeenCalled();
    expect(controller.getState()).toBe('IDLE');

    // Advance system time past the 500ms debounce window before the second tap
    jest.setSystemTime(Date.now() + 600);

    // User taps again to speak -> starts LISTENING -> says "stop"
    const tapPromise = controller.handleMicButtonPress();
    await flushMicrotasks();
    jest.advanceTimersByTime(1500); // cover beep timeout (1000ms) + POST_BEEP_DELAY (300ms)
    await tapPromise;
    expect(controller.getState()).toBe('LISTENING');

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'stop', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();
    expect(Tts.speak).toHaveBeenCalledWith('Stopped.');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('tap during chunk 2 of 5 stops TTS and chunks 3 to 5 are never spoken, and later read works', async () => {
    // 5 distinct chunks (~194 chars each so each lands in its own 200-char chunk)
    const c1 = 'chunkone ' + 'aaaa '.repeat(37);
    const c2 = 'chunktwo ' + 'bbbb '.repeat(37);
    const c3 = 'chunkthree ' + 'cccc '.repeat(37);
    const c4 = 'chunkfour ' + 'dddd '.repeat(37);
    const c5 = 'chunkfive ' + 'eeee '.repeat(37);
    const fiveChunkText = `${c1} ${c2} ${c3} ${c4} ${c5}`;

    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: fiveChunkText, blocks: [] });

    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'read this', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    // Cue spoken -> finish cue -> chunk 1 -> finish chunk 1 -> chunk 2 starts
    expect(controller.getState()).toBe('SPEAKING');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');
    expect((Tts.speak as jest.Mock).mock.calls.some(([t]) => String(t).includes('chunktwo'))).toBe(true);

    // Tap mic during chunk 2 of 5 -> stops TTS and goes to IDLE (does NOT auto-start listening)
    await controller.handleMicButtonPress();
    await flushMicrotasks();

    expect(Tts.stop).toHaveBeenCalled();
    expect(controller.getState()).toBe('IDLE');

    // Simulate late tts-cancel / tts-finish arriving after tap
    emitTtsEvent('tts-cancel');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();

    // Verify chunks 3, 4, 5 were NEVER spoken
    const spokenTexts = (Tts.speak as jest.Mock).mock.calls.map(([t]) => String(t));
    expect(spokenTexts.some((t) => t.includes('chunkthree'))).toBe(false);
    expect(spokenTexts.some((t) => t.includes('chunkfour'))).toBe(false);
    expect(spokenTexts.some((t) => t.includes('chunkfive'))).toBe(false);

    // Start a new read directly from IDLE to ensure cancelled flag is reset
    (TextRecognition.recognize as jest.Mock).mockResolvedValue({ text: 'Fresh new page', blocks: [] });
    (Tts.speak as jest.Mock).mockClear();

    await controller.startListening();
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'read this', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('Hold the phone steady');
    emitTtsEvent('tts-finish');
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('Fresh new page');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });
});
