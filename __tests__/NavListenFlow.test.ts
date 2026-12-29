jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    release: jest.fn(),
    isStreaming: jest.fn(() => false),
    ensurePermission: jest.fn(async () => true),
    capturePhoto: jest.fn(),
  },
}));

jest.mock('../src/ui/feedback', () => ({
  playBeepAndHaptic: jest.fn(async () => {}),
  playNavStartCue: jest.fn(async () => {}),
}));

const speechListeners: Record<string, Array<(payload?: unknown) => void>> = {};
const ttsListeners: Record<string, Array<(...args: unknown[]) => void>> = {};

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

import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { VoiceController } from '../src/core/VoiceController';
import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { playNavStartCue } from '../src/ui/feedback';
import { resolveYesNoWithRetry } from '../src/modules/navigation/services/voice/navigationVoiceChoice';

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
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

describe('N1b Navigation Voice Listen Flow', () => {
  let controller: VoiceController;
  let stopForCommandSttSpy: jest.SpyInstance;
  let restartAfterCommandSttSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    for (const k of Object.keys(speechListeners)) delete speechListeners[k];
    for (const k of Object.keys(ttsListeners)) delete ttsListeners[k];

    controller = new VoiceController(new ModuleRegistry());
    const wakeService = (controller as unknown as {
      wakeService: {
        stopForCommandStt: () => Promise<void>;
        restartAfterCommandStt: () => Promise<void>;
      };
    }).wakeService;
    stopForCommandSttSpy = jest
      .spyOn(wakeService, 'stopForCommandStt')
      .mockResolvedValue(undefined);
    restartAfterCommandSttSpy = jest
      .spyOn(wakeService, 'restartAfterCommandStt')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    controller.destroy();
    jest.useRealTimers();
  });

  it('pauses wake during confirm/choice listen and resumes 300ms after flow ends', async () => {
    const listenPromise = controller.listenOnce(8000, true, {
      suppressWakeRestart: true,
      cueMode: 'nav',
    });

    await flushMicrotasks();
    jest.advanceTimersByTime(500);
    await flushMicrotasks();

    expect(stopForCommandSttSpy).toHaveBeenCalledTimes(1);
    expect(playNavStartCue).toHaveBeenCalledTimes(1);
    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'yes' }],
    });

    const result = await listenPromise;
    expect(result).toBe('yes');
    // Wake must NOT restart yet while suppressWakeRestart is active
    expect(restartAfterCommandSttSpy).not.toHaveBeenCalled();

    // Resume after flow ends -> 300ms delay
    controller.resumeWakeAfterNavFlow();
    jest.advanceTimersByTime(250);
    expect(restartAfterCommandSttSpy).not.toHaveBeenCalled();
    jest.advanceTimersByTime(100);
    expect(restartAfterCommandSttSpy).toHaveBeenCalledTimes(1);
  });

  it('opens mic only after real TTS finish event, not before', async () => {
    const speakPromise = controller.speakAndWait('Should I start navigation to Station?', 'NORMAL');
    await flushMicrotasks();

    const listenPromise = controller.listenOnce(8000, true, {
      suppressWakeRestart: true,
      cueMode: 'nav',
    });
    await flushMicrotasks();

    // TTS has not finished yet -> mic MUST NOT open
    jest.advanceTimersByTime(1000);
    await flushMicrotasks();
    expect(ExpoSpeechRecognitionModule.start).not.toHaveBeenCalled();

    // Now real TTS finish fires
    emitTtsEvent('tts-finish');
    await speakPromise;
    await flushMicrotasks();

    // Wait 300ms post-TTS, flush async steps (wake stop, perm check, nav cue), then 100ms post-cue
    jest.advanceTimersByTime(350);
    await flushMicrotasks();
    jest.advanceTimersByTime(150);
    await flushMicrotasks();

    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'yes' }],
    });
    await expect(listenPromise).resolves.toBe('yes');
  });

  it('accepts partial "yes" after 600ms stability', async () => {
    const listenPromise = controller.listenOnce(8000, true, {
      suppressWakeRestart: true,
      cueMode: 'nav',
    });
    await flushMicrotasks();
    jest.advanceTimersByTime(500);
    await flushMicrotasks();

    emitSpeechEvent('result', {
      isFinal: false,
      results: [{ transcript: 'yes' }],
    });

    // Not stopped before 600ms
    jest.advanceTimersByTime(500);
    expect(ExpoSpeechRecognitionModule.stop).not.toHaveBeenCalled();

    // At 600ms stability, stop() is called
    jest.advanceTimersByTime(150);
    expect(ExpoSpeechRecognitionModule.stop).toHaveBeenCalledTimes(1);

    // Recognizer emits 'end' with lastPartialTranscript
    emitSpeechEvent('end');
    await expect(listenPromise).resolves.toBe('yes');
  });

  it('records <1500ms instant-end in meta so caller can retry once', async () => {
    const listenPromise = controller.listenOnce(8000, true, {
      suppressWakeRestart: true,
      cueMode: 'nav',
    });
    await flushMicrotasks();
    jest.advanceTimersByTime(500);
    await flushMicrotasks();

    // Recognizer ends at 400ms with no speech
    jest.advanceTimersByTime(400);
    emitSpeechEvent('end');

    const text = await listenPromise;
    expect(text).toBe('');
    const meta = controller.getLastNavListenMeta();
    expect(meta.elapsed).toBeLessThan(1500);
    expect(meta.endReason).toBe('no-speech');
  });

  it('treats full-length 8s silence as empty/unclear and never starts navigation', async () => {
    const listenPromise = controller.listenOnce(8000, true, {
      suppressWakeRestart: true,
      cueMode: 'nav',
    });
    await flushMicrotasks();
    jest.advanceTimersByTime(500);
    await flushMicrotasks();

    // Full 8000ms silence + 1000ms postStop grace
    jest.advanceTimersByTime(8000);
    await flushMicrotasks();
    jest.advanceTimersByTime(1100);
    await flushMicrotasks();

    const text = await listenPromise;
    expect(text).toBe('');
    const meta = controller.getLastNavListenMeta();
    expect(meta.elapsed).toBeGreaterThanOrEqual(8000);
    expect(meta.endReason).toBe('timeout');

    // Verify resolveYesNoWithRetry with silence retries once and never starts nav
    const spoken: string[] = [];
    const outcome = await resolveYesNoWithRetry({
      placeName: 'City Hospital',
      speak: async (msg) => {
        spoken.push(msg);
      },
      listen: async () => '',
      getButtonChoice: () => null,
      isMounted: () => true,
    });

    expect(outcome).toEqual({ outcome: 'empty' });
    expect(spoken).toEqual([
      'Should I start navigation to City Hospital?',
      "Sorry, I didn't hear that. Say yes to start, or no to cancel.",
      'Please say yes or no.',
      'Navigation cancelled. Say navigate to try again.',
    ]);
  });
});

describe('N1c Pending Question Mic-Button Routing', () => {
  let controller: VoiceController;
  let registry: ModuleRegistry;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    for (const k of Object.keys(speechListeners)) delete speechListeners[k];
    for (const k of Object.keys(ttsListeners)) delete ttsListeners[k];
    registry = new ModuleRegistry();
    controller = new VoiceController(registry);
  });

  afterEach(() => {
    controller.destroy();
    jest.useRealTimers();
  });

  it('routes final transcript from main mic path to pending confirm question instead of intent matcher', async () => {
    const onAnswer = jest.fn();
    const resolveSpy = jest.spyOn(registry, 'resolve');

    controller.setPendingNavQuestion('confirm', onAnswer);
    expect(controller.hasPendingNavQuestion()).toBe(true);

    const listenPromise = controller.listenForPendingNavQuestion('confirm', 8000);
    await flushMicrotasks();
    jest.advanceTimersByTime(350);
    await flushMicrotasks();
    jest.advanceTimersByTime(350);
    await flushMicrotasks();

    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'yes' }],
    });

    await expect(listenPromise).resolves.toBe('yes');
    expect(onAnswer).toHaveBeenCalledWith('yes');
    expect(resolveSpy).not.toHaveBeenCalled();

    controller.clearPendingNavQuestion('answered');
    expect(controller.hasPendingNavQuestion()).toBe(false);
  });

  it('allows tapping the big mic button while a choice question is pending and routes "two"', async () => {
    const onAnswer = jest.fn();
    controller.setPendingNavQuestion('choice', onAnswer);

    const tapPromise = controller.handleMicButtonPress();
    await flushMicrotasks();
    jest.advanceTimersByTime(350);
    await flushMicrotasks();
    await tapPromise;

    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledTimes(1);

    emitSpeechEvent('result', {
      isFinal: true,
      results: [{ transcript: 'two' }],
    });
    await flushMicrotasks();

    expect(onAnswer).toHaveBeenCalledWith('two');
  });

  it('clears pending question on 20s timeout and on button cancel', async () => {
    const onAnswer = jest.fn();
    const onCancel = jest.fn();

    controller.setPendingNavQuestion('confirm', onAnswer, onCancel);
    expect(controller.hasPendingNavQuestion()).toBe(true);

    jest.advanceTimersByTime(20000);
    expect(controller.hasPendingNavQuestion()).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);

    const onCancel2 = jest.fn();
    controller.setPendingNavQuestion('confirm', onAnswer, onCancel2);
    const listenPromise = controller.listenForPendingNavQuestion('confirm', 8000);
    await flushMicrotasks();
    jest.advanceTimersByTime(350);
    await flushMicrotasks();
    jest.advanceTimersByTime(350);
    await flushMicrotasks();

    controller.clearPendingNavQuestion('button');
    await controller.cancelListening();

    await expect(listenPromise).resolves.toBe('');
    expect(controller.hasPendingNavQuestion()).toBe(false);
    expect(onCancel2).toHaveBeenCalledTimes(1);
  });

  it('preserves retry rule when first answer is empty and second is "yes"', async () => {
    const spoken: string[] = [];
    const answers = ['', 'yes'];
    const outcome = await resolveYesNoWithRetry({
      placeName: 'Central Park',
      speak: async (msg) => {
        spoken.push(msg);
      },
      listen: async () => answers.shift() ?? '',
      getButtonChoice: () => null,
      isMounted: () => true,
    });

    expect(outcome).toEqual({ outcome: 'yes' });
    expect(spoken).toEqual([
      'Should I start navigation to Central Park?',
      "Sorry, I didn't hear that. Say yes to start, or no to cancel.",
    ]);
  });
});
