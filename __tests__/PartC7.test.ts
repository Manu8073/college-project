import {
  adjustSpeechRate,
  adjustSpeechVolume,
  parseSettingsVoiceCommand,
  resetAppSettingsForTest,
  setSosContact,
  setVibrationSetting,
} from '../src/core/AppSettings';
import {
  clearLastReadChunksForTest,
  classifyOcrFailure,
  createReadTextModule,
} from '../src/modules/ReadTextModule';
import { CameraService } from '../src/core/CameraService';
import { SosController } from '../src/core/SosService';
import {
  formatCrashLog,
  recordCrashTimestamp,
  type CrashTrackerState,
} from '../src/core/CrashGuard';

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  PermissionsAndroid: {
    PERMISSIONS: { SEND_SMS: 'android.permission.SEND_SMS' },
    RESULTS: { GRANTED: 'granted' },
    check: jest.fn(async () => false),
    request: jest.fn(async () => 'denied'),
  },
  Linking: { openURL: jest.fn(async () => undefined) },
  NativeModules: {},
  Vibration: { vibrate: jest.fn() },
  StyleSheet: { create: (s: unknown) => s },
}));
jest.mock('expo-file-system', () => ({
  File: class {},
  Paths: { document: null },
}));
jest.mock('expo-camera', () => ({ Camera: {} }));
jest.mock('react-native-vision-camera', () => ({
  Camera: () => null,
  useCameraDevice: () => null,
  useFrameProcessor: () => () => undefined,
}));
jest.mock('vision-camera-resize-plugin', () => ({
  useResizePlugin: () => ({ resize: jest.fn() }),
}));
jest.mock('@react-native-ml-kit/text-recognition', () => ({
  __esModule: true,
  default: { recognize: jest.fn() },
  TextRecognitionScript: { LATIN: 'LATIN', DEVANAGARI: 'DEVANAGARI' },
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('react-native-geolocation-service', () => ({
  getCurrentPosition: jest.fn(),
}));

describe('Part C7: F1 OCR feedback, repeat, and rate limits', () => {
  beforeEach(() => {
    resetAppSettingsForTest();
    clearLastReadChunksForTest();
  });

  test('classifyOcrFailure returns blur, few_chars, and dark feedback', () => {
    expect(classifyOcrFailure(1, 25, false)).toEqual({
      reason: 'blur',
      message: 'Hold the phone steady.',
    });
    expect(classifyOcrFailure(1, 5, false)).toEqual({
      reason: 'few_chars',
      message: 'Move the phone closer.',
    });
    expect(classifyOcrFailure(2, 40, true)).toEqual({
      reason: 'dark',
      message: 'Add more light.',
    });
  });

  test('read slower / faster clamps speechRateMultiplier between 0.6 and 1.4', async () => {
    const cam = new CameraService();
    const mod = createReadTextModule(cam);

    for (let i = 0; i < 6; i++) {
      await mod.handle({ transcript: 'read slower', lang: 'en-IN' });
    }
    expect(adjustSpeechRate('slower').speechRateMultiplier).toBe(0.6);

    for (let i = 0; i < 10; i++) {
      await mod.handle({ transcript: 'read faster', lang: 'en-IN' });
    }
    expect(adjustSpeechRate('faster').speechRateMultiplier).toBe(1.4);
  });

  test('repeat when nothing read yet prompts to say read text', async () => {
    const cam = new CameraService();
    const mod = createReadTextModule(cam);
    const res = await mod.handle({ transcript: 'repeat', lang: 'en-IN' });
    expect(res[0].text).toContain('Nothing to repeat');
  });
});

describe('Part C7: F2 SOS countdown, cancel, and no-contact path', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetAppSettingsForTest();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('no contact saved speaks prompt and does not start countdown', () => {
    const speak = jest.fn();
    const sos = new SosController({ speak, vibrate: jest.fn() });
    expect(sos.startCountdown()).toBe(false);
    expect(speak).toHaveBeenCalledWith(
      'No emergency contact. Say set emergency contact.',
      'HIGH'
    );
    expect(sos.isCountingDown()).toBe(false);
  });

  test('countdown cancels on tap/stop before sending', () => {
    setSosContact({ name: 'Mom', phone: '9876543210' });
    const speak = jest.fn();
    const sendSms = jest.fn(async () => true);
    const sos = new SosController({ speak, vibrate: jest.fn(), sendSms });

    expect(sos.startCountdown()).toBe(true);
    expect(sos.isCountingDown()).toBe(true);
    jest.advanceTimersByTime(2000);
    expect(sos.cancel('screen_tap')).toBe(true);
    expect(sos.isCountingDown()).toBe(false);
    jest.advanceTimersByTime(5000);
    expect(sendSms).not.toHaveBeenCalled();
  });

  test('countdown dispatches SOS after 5 seconds when not cancelled', async () => {
    setSosContact({ name: 'Mom', phone: '9876543210' });
    const speak = jest.fn();
    const sendSms = jest.fn(async () => true);
    const sos = new SosController({
      speak,
      vibrate: jest.fn(),
      getLocation: async () => ({ lat: 14.8, lon: 74.13, isFallback: false }),
      sendSms,
    });

    sos.startCountdown();
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();

    expect(sendSms).toHaveBeenCalledWith(
      '9876543210',
      'Emergency. I need help. My location: https://maps.google.com/?q=14.800000,74.130000'
    );
  });
});

describe('Part C7: F3 Voice settings parse and persistence', () => {
  beforeEach(() => {
    resetAppSettingsForTest();
  });

  test('parses speak/vibration/settings commands and does not clash with read slower', () => {
    expect(parseSettingsVoiceCommand('speak slower')).toEqual({ type: 'speak_slower' });
    expect(parseSettingsVoiceCommand('speak faster')).toEqual({ type: 'speak_faster' });
    expect(parseSettingsVoiceCommand('speak louder')).toEqual({ type: 'speak_louder' });
    expect(parseSettingsVoiceCommand('speak softer')).toEqual({ type: 'speak_softer' });
    expect(parseSettingsVoiceCommand('stop vibration')).toEqual({ type: 'stop_vibration' });
    expect(parseSettingsVoiceCommand('start vibration')).toEqual({ type: 'start_vibration' });
    expect(parseSettingsVoiceCommand('what are my settings')).toEqual({ type: 'read_settings' });
    expect(parseSettingsVoiceCommand('open settings')).toEqual({ type: 'open_settings' });
    expect(parseSettingsVoiceCommand('settings', false)).toEqual({ type: 'open_settings' });
    expect(parseSettingsVoiceCommand('close settings', true)).toEqual({ type: 'close_settings' });
    expect(parseSettingsVoiceCommand('back', true)).toEqual({ type: 'close_settings' });
    expect(parseSettingsVoiceCommand('read slower')).toBeNull();
  });

  test('adjustSpeechVolume clamps to [0.2, 1.0] and vibration toggles', () => {
    for (let i = 0; i < 10; i++) adjustSpeechVolume('softer');
    expect(adjustSpeechVolume('softer').speechVolume).toBe(0.2);
    for (let i = 0; i < 10; i++) adjustSpeechVolume('louder');
    expect(adjustSpeechVolume('louder').speechVolume).toBe(1.0);
    expect(setVibrationSetting(false).vibrationEnabled).toBe(false);
    expect(setVibrationSetting(true).vibrationEnabled).toBe(true);
  });
});

describe('Part C7: F4 Crash tracker and 3-errors-in-30s rule', () => {
  test('triggers halt only when 3 errors occur within 30 seconds', () => {
    const tracker: CrashTrackerState = { timestamps: [] };
    expect(recordCrashTimestamp(tracker, 1000)).toEqual({ count: 1, shouldHalt: false });
    expect(recordCrashTimestamp(tracker, 10000)).toEqual({ count: 2, shouldHalt: false });
    expect(recordCrashTimestamp(tracker, 25000)).toEqual({ count: 3, shouldHalt: true });
    // After 30s passes, old timestamps expire
    expect(recordCrashTimestamp(tracker, 60000)).toEqual({ count: 1, shouldHalt: false });
  });

  test('formatCrashLog includes screen, count, message, and max 5 stack lines', () => {
    const err = new Error('Boom');
    err.stack = 'L1\nL2\nL3\nL4\nL5\nL6\nL7';
    const log = formatCrashLog(err, 'Navigation', 2);
    expect(log).toContain('[CRASH] screen=Navigation count=2 message="Boom"');
    expect(log).toContain('L5');
    expect(log).not.toContain('L6');
  });
});
