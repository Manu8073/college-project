jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    release: jest.fn(),
    isStreaming: jest.fn(() => false),
    ensurePermission: jest.fn(async () => true),
    capturePhoto: jest.fn(),
  },
}));

import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import Tts from 'react-native-tts';
import { VoiceController, VoiceState } from '../src/core/VoiceController';
import { cameraService } from '../src/core/CameraService';
import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { EchoModule } from '../src/modules/echo';

const speechListeners: Record<string, Array<(payload?: unknown) => void>> = {};
const ttsListeners: Record<string, Array<(...args: unknown[]) => void>> = {};

jest.mock('../src/ui/feedback', () => ({
  playBeepAndHaptic: jest.fn(async () => {}),
}));

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn(() => true),
    getSpeechRecognitionServices: jest.fn(() => ['com.google.android.googlequicksearchbox']),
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
    speak: jest.fn(() => 'utterance-1'),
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
  for (const cb of speechListeners[event] || []) {
    cb(payload);
  }
}

function emitTtsEvent(event: string): void {
  for (const cb of ttsListeners[event] || []) {
    cb();
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

async function tapMic(controller: VoiceController): Promise<void> {
  const p = controller.handleMicButtonPress();
  await flushMicrotasks();
  jest.advanceTimersByTime(300);
  await p;
}

describe('VoiceController (expo-speech-recognition)', () => {
  let registry: ModuleRegistry;
  let controller: VoiceController;
  let states: VoiceState[];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    for (const key of Object.keys(speechListeners)) delete speechListeners[key];
    for (const key of Object.keys(ttsListeners)) delete ttsListeners[key];

    (cameraService.isStreaming as jest.Mock).mockReturnValue(false);
    (ExpoSpeechRecognitionModule.isRecognitionAvailable as jest.Mock).mockReturnValue(true);
    (ExpoSpeechRecognitionModule.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
    });
    (ExpoSpeechRecognitionModule.requestPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: 'granted',
    });

    registry = new ModuleRegistry();
    registry.register(EchoModule);
    controller = new VoiceController(registry);

    states = [];
    controller.subscribe({
      onStateChange: (s) => states.push(s),
    });
  });

  afterEach(() => {
    controller.destroy();
    jest.useRealTimers();
  });

  test('normal flow: tap -> listen (en-IN, interimResults, continuous=false) -> echo -> TTS -> IDLE', async () => {
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');
    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledWith({
      lang: 'en-IN',
      interimResults: true,
      continuous: false,
    });

    emitSpeechEvent('start');
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'hello netra', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith(
      "I didn't understand. You can say detect objects, find an object, read text, or check currency."
    );

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
    expect(states).toEqual(['IDLE', 'LISTENING', 'PROCESSING', 'SPEAKING', 'IDLE']);
  });

  test('unavailable recognizer speaks "Speech recognition is not available on this phone"', async () => {
    (ExpoSpeechRecognitionModule.isRecognitionAvailable as jest.Mock).mockReturnValue(false);

    await tapMic(controller);
    await flushMicrotasks();

    expect(ExpoSpeechRecognitionModule.start).not.toHaveBeenCalled();
    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('Speech recognition is not available on this phone');

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('permission denied speaks "Microphone permission is needed"', async () => {
    (ExpoSpeechRecognitionModule.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
    });
    (ExpoSpeechRecognitionModule.requestPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: 'denied',
    });

    await tapMic(controller);
    await flushMicrotasks();

    expect(ExpoSpeechRecognitionModule.start).not.toHaveBeenCalled();
    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith('Microphone permission is needed');

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('no-speech / STT error logs full code+message and speaks fallback', async () => {
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');

    emitSpeechEvent('error', {
      error: 'no-speech',
      code: 7,
      message: 'No speech match',
    });
    await flushMicrotasks();

    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith("I didn't catch that, please try again");
    expect(
      controller.getEvents().some((e) => e.message.includes('error=no-speech code=7'))
    ).toBe(true);

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('6s max listen timeout stops recognizer and falls back if no result arrives', async () => {
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');

    jest.advanceTimersByTime(6000);
    await flushMicrotasks();
    expect(ExpoSpeechRecognitionModule.stop).toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    await flushMicrotasks();

    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith("I didn't catch that, please try again");
  });

  test('TTS never finishing triggers 2s fallback timer and returns to IDLE', async () => {
    await tapMic(controller);
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'hi', confidence: 0.9, segments: [] }],
    });
    await flushMicrotasks();

    expect(controller.getState()).toBe('SPEAKING');
    expect(Tts.speak).toHaveBeenCalledWith(
      "I didn't understand. You can say detect objects, find an object, read text, or check currency."
    );

    jest.advanceTimersByTime(8000);

    expect(controller.getState()).toBe('IDLE');
    expect(controller.getEvents().some((e) => e.message.includes('TTS_FALLBACK_2S'))).toBe(true);
  });

  test('tap during each state: IDLE -> LISTENING -> cancel -> IDLE; SPEAKING -> stop TTS & LISTENING', async () => {
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');

    jest.advanceTimersByTime(500);
    await tapMic(controller);
    expect(ExpoSpeechRecognitionModule.abort).toHaveBeenCalled();
    expect(controller.getState()).toBe('IDLE');

    jest.advanceTimersByTime(500);
    await tapMic(controller);
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'testing interrupt', confidence: 0.9, segments: [] }],
    });
    await flushMicrotasks();
    expect(controller.getState()).toBe('SPEAKING');

    // Tap during SPEAKING -> stops TTS and goes to IDLE (does NOT auto-start listening)
    jest.advanceTimersByTime(500);
    await tapMic(controller);
    expect(Tts.stop).toHaveBeenCalled();
    expect(controller.getState()).toBe('IDLE');

    // User taps again from IDLE -> starts LISTENING
    jest.advanceTimersByTime(500);
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');
  });

  test('watchdog speaks fallback and resets to IDLE if stuck in PROCESSING for 10 seconds', async () => {
    registry.register({
      id: 'navigation',
      intents: ['navigate'],
      handle: () => new Promise(() => {}),
    });

    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'navigate to central station', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();
    expect(controller.getState()).toBe('PROCESSING');

    jest.advanceTimersByTime(10001);
    await flushMicrotasks();

    expect(
      controller.getEvents().some((e) => e.message.includes('WATCHDOG_TIMEOUT'))
    ).toBe(true);
    expect(Tts.speak).toHaveBeenCalledWith('Something took too long. Ready.');

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('logs at most last 10 [VC] events with timestamps', async () => {
    for (let i = 0; i < 8; i++) {
      jest.advanceTimersByTime(500);
      await tapMic(controller);
      jest.advanceTimersByTime(500);
      await tapMic(controller);
    }
    const events = controller.getEvents();
    expect(events.length).toBeLessThanOrEqual(10);
    expect(events[0].message.startsWith('[VC] ')).toBe(true);
    expect(events[0].timestamp).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
  });

  test('module that speaks via speakCue and returns [] does NOT trigger "I\'m not sure" fallback', async () => {
    registry.register({
      id: 'obstacle',
      intents: ['detect_objects'],
      handle: async (ctx) => {
        ctx.speakCue?.('Scanning for obstacles.', 'HIGH');
        return [];
      },
    });

    await tapMic(controller);
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'detect objects', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();

    expect(Tts.speak).toHaveBeenCalledWith('Scanning for obstacles.');
    expect(Tts.speak).not.toHaveBeenCalledWith("I'm not sure. Please try again.");

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('HIGH priority speakCue interrupts active NORMAL speakCue; NORMAL >3s old is dropped', async () => {
    let savedSpeakCue: ((text: string, priority?: 'CRITICAL' | 'HIGH' | 'NORMAL') => void) | undefined;
    registry.register({
      id: 'obstacle',
      intents: ['detect_objects'],
      handle: async (ctx) => {
        savedSpeakCue = ctx.speakCue;
        ctx.speakCue?.('Scanning for obstacles.', 'HIGH');
        return [];
      },
    });

    await tapMic(controller);
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'detect objects', confidence: 0.95, segments: [] }],
    });
    await flushMicrotasks();
    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');

    // Speak NORMAL everyday item (4 words -> fallbackMs = 1400 + 2000 = 3400ms)
    savedSpeakCue?.('Laptop ahead, very close', 'NORMAL');
    await flushMicrotasks();
    expect(Tts.speak).toHaveBeenCalledWith('Laptop ahead, very close');

    // Queue another NORMAL everyday item
    savedSpeakCue?.('Bottle left, close', 'NORMAL');
    await flushMicrotasks();

    // Advance 3.1s: queued Bottle expires (>3s) while Laptop (3.4s fallback) is still SPEAKING
    jest.advanceTimersByTime(3100);

    // Now HIGH hazard arrives -> interrupts current NORMAL speech
    savedSpeakCue?.('Person ahead, very close', 'HIGH');
    await flushMicrotasks();
    expect(Tts.stop).toHaveBeenCalled();
    expect(Tts.speak).toHaveBeenCalledWith('Person ahead, very close');

    // Finish hazard -> queued Bottle (>3s old) must be dropped, not spoken
    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(Tts.speak).not.toHaveBeenCalledWith('Bottle left, close');
  });

  test('saying "stop" releases camera and speaks "Stopped."', async () => {
    await tapMic(controller);
    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'stop', confidence: 0.99, segments: [] }],
    });
    await flushMicrotasks();

    expect(cameraService.release).toHaveBeenCalled();
    expect(Tts.speak).toHaveBeenCalledWith('Stopped.');

    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');
  });

  test('tap during active obstacle scan stops scan with no STT start, speaks "Stopped.", then next tap listens', async () => {
    (cameraService.isStreaming as jest.Mock).mockReturnValue(true);

    await controller.handleMicButtonPress();
    await flushMicrotasks();

    expect(ExpoSpeechRecognitionModule.start).not.toHaveBeenCalled();
    expect(Tts.stop).toHaveBeenCalled();
    expect(cameraService.release).toHaveBeenCalledWith('tap_stop');
    expect(Tts.speak).toHaveBeenCalledWith('Stopped.');

    // Scan is now stopped
    (cameraService.isStreaming as jest.Mock).mockReturnValue(false);
    emitTtsEvent('tts-finish');
    emitTtsEvent('tts-finish');
    expect(controller.getState()).toBe('IDLE');

    // Next tap after 500ms starts listening as normal
    jest.advanceTimersByTime(500);
    await tapMic(controller);
    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toBe('LISTENING');
  });

  test('tap when idle starts listening', async () => {
    (cameraService.isStreaming as jest.Mock).mockReturnValue(false);
    await tapMic(controller);
    expect(controller.getState()).toBe('LISTENING');
    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);
  });

  test('double tap within 500ms is ignored', async () => {
    // Date.now() doesn't advance with jest.advanceTimersByTime alone;
    // keep system time fixed so both taps see the same Date.now() — debounce triggers.
    const start = Date.now();
    jest.setSystemTime(start);

    const p1 = controller.handleMicButtonPress();
    // Second tap at start+100ms (< 500ms debounce window) — must be ignored
    jest.advanceTimersByTime(100);
    jest.setSystemTime(start + 100);
    const p2 = controller.handleMicButtonPress(); // debounced — returns immediately
    await p2;

    // Advance past POST_BEEP_DELAY (300ms) so p1 can proceed to startListening
    jest.advanceTimersByTime(300);
    await flushMicrotasks();
    // Advance past the MAX_LISTEN_MS timer that startListening sets
    jest.runAllTimers();
    await flushMicrotasks();
    await p1;

    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);
    expect(
      controller.getEvents().some((e) => e.message.includes('TAP_MIC_IGNORED reason=debounce_500ms'))
    ).toBe(true);
  });
});
