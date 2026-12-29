/**
 * AssistantAI.test.ts
 * Tests for: consent flow, offline/error messages, weather text,
 * spoken-string hygiene guard.
 */

import {
  initAskAiModule,
  handleAskAi,
  handleWeather,
  askForConsent,
  setBackendBaseUrlOverrideForTest,
} from '../src/modules/assistant/AskAiModule';
import { resetAppSettingsForTest, saveAppSettings, getAppSettings } from '../src/core/AppSettings';
import { SceneModule } from '../src/modules/scene';
import { cameraService } from '../src/core/CameraService';
import { manipulateAsync } from 'expo-image-manipulator';

jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  manipulateAsync: jest.fn(async () => ({
    uri: 'file://resized.jpg',
    width: 640,
    height: 480,
    base64: 'mockJpegBase64==',
  })),
}));

jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    capturePhoto: jest.fn(async () => ({
      uri: 'file://photo.jpg',
      width: 1280,
      height: 960,
    })),
  },
}));

// ── Mock fetch globally ──────────────────────────────────────────────────────

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

// ── Mock deps ────────────────────────────────────────────────────────────────

let mockTranscript = 'yes';
let speakCalls: string[] = [];

beforeEach(() => {
  resetAppSettingsForTest();
  setBackendBaseUrlOverrideForTest('https://api.netra.test');
  mockFetch.mockReset();
  speakCalls = [];
  mockTranscript = 'yes';
  initAskAiModule({
    getInstallId: async () => 'test-install-id',
    listenOnce: async (_ms) => mockTranscript,
    speak: async (text) => { speakCalls.push(text); },
  });
});

afterEach(() => {
  setBackendBaseUrlOverrideForTest(undefined);
});

// ── Consent flow ─────────────────────────────────────────────────────────────

describe('Consent flow', () => {
  it('grants consent on "yes" and saves setting', async () => {
    mockTranscript = 'yes';
    const granted = await askForConsent();
    expect(granted).toBe(true);
    expect(getAppSettings().onlineQuestionsEnabled).toBe(true);
    expect(getAppSettings().onlineQuestionsConsentShown).toBe(true);
    // No request should have been made
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('denies consent on "no" and saves setting', async () => {
    mockTranscript = 'no';
    const granted = await askForConsent();
    expect(granted).toBe(false);
    expect(getAppSettings().onlineQuestionsEnabled).toBe(false);
    expect(getAppSettings().onlineQuestionsConsentShown).toBe(true);
  });

  it('denies consent on unclear answer, nothing sent', async () => {
    mockTranscript = 'maybe';
    const granted = await askForConsent();
    expect(granted).toBe(false);
    expect(getAppSettings().onlineQuestionsEnabled).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('denies consent on empty answer, nothing sent', async () => {
    mockTranscript = '';
    const granted = await askForConsent();
    expect(granted).toBe(false);
    expect(getAppSettings().onlineQuestionsEnabled).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('skips consent prompt if already enabled', async () => {
    saveAppSettings({ onlineQuestionsEnabled: true, onlineQuestionsConsentShown: true });
    const granted = await askForConsent();
    expect(granted).toBe(true);
    // Should not speak the consent prompt again
    expect(speakCalls.length).toBe(0);
  });
});

// ── handleAskAi – offline/error messages ─────────────────────────────────────

describe('handleAskAi – error responses', () => {
  beforeEach(() => {
    // Pre-grant consent
    saveAppSettings({ onlineQuestionsEnabled: true, onlineQuestionsConsentShown: true });
  });

  it('returns offline message on network error', async () => {
    mockFetch.mockRejectedValue(new Error('Network request failed'));
    const result = await handleAskAi('who was the first person on the moon');
    expect(result).toBe("I can't reach the internet. Online questions need a connection.");
  });

  it('returns "cannot answer" on 503 unavailable', async () => {
    mockFetch.mockResolvedValue({
      ok: false, status: 503,
      json: async () => ({ error: 'unavailable' }),
    } as Response);
    const result = await handleAskAi('test question');
    expect(result).toBe("I can't answer that right now.");
  });

  it('returns busy message on 503 breaker_open', async () => {
    mockFetch.mockResolvedValue({
      ok: false, status: 503,
      json: async () => ({ error: 'breaker_open' }),
    } as Response);
    const result = await handleAskAi('test question');
    expect(result).toBe('Online questions are busy. Please try again later.');
  });

  it('returns timeout message on 504 or AbortError', async () => {
    mockFetch.mockResolvedValue({
      ok: false, status: 504,
      json: async () => ({ error: 'timeout' }),
    } as Response);
    expect(await handleAskAi('test question')).toBe('That took too long. Please try again.');

    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    mockFetch.mockRejectedValue(abortErr);
    expect(await handleAskAi('test question')).toBe('That took too long. Please try again.');
  });

  it('returns busy message on 429', async () => {
    mockFetch.mockResolvedValue({
      ok: false, status: 429,
      json: async () => ({ error: 'rate_limited' }),
    } as Response);
    const result = await handleAskAi('test question');
    expect(result).toBe('Online questions are busy. Please try again later.');
  });

  it('returns "not sure" on empty answer', async () => {
    mockFetch.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ answer: '' }),
    } as Response);
    const result = await handleAskAi('test question');
    expect(result).toBe("I'm not sure.");
  });

  it('posts to /api/ask without imageBase64 for text-only questions', async () => {
    mockFetch.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ answer: 'Bengaluru is the capital of Karnataka.' }),
    } as Response);
    const result = await handleAskAi('what is the capital of Karnataka', { lang: 'en-IN' });
    expect(result).toBe('Bengaluru is the capital of Karnataka.');
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.netra.test/api/ask',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          question: 'what is the capital of Karnataka',
          installId: 'test-install-id',
          lang: 'en-IN',
        }),
      })
    );
  });

  it('returns unavailable message when backend URL is missing in release', async () => {
    setBackendBaseUrlOverrideForTest(null);
    expect(await handleAskAi('who invented the radio')).toBe(
      "Online questions aren't available right now."
    );
    expect(await handleWeather(12.97, 77.59)).toBe(
      "Online questions aren't available right now."
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

// ── SceneModule (camera + Gemini) ────────────────────────────────────────────

describe('SceneModule', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does not capture a photo when consent is denied', async () => {
    mockTranscript = 'no';
    const messages = await SceneModule.handle({
      transcript: 'what is in front of me',
      lang: 'en-IN',
    });
    expect(messages).toEqual([]);
    expect(cameraService.capturePhoto).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('captures, resizes to 640px JPEG 0.7, and posts imageBase64 when enabled', async () => {
    saveAppSettings({ onlineQuestionsEnabled: true, onlineQuestionsConsentShown: true });
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ answer: 'There is a wooden desk in front of you.' }),
    } as Response);

    const messages = await SceneModule.handle({
      transcript: 'what is in front of me',
      lang: 'en-IN',
    });

    expect(cameraService.capturePhoto).toHaveBeenCalledTimes(1);
    expect(manipulateAsync).toHaveBeenCalledWith(
      'file://photo.jpg',
      [{ resize: { width: 640 } }],
      expect.objectContaining({ compress: 0.7, base64: true })
    );
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.netra.test/api/ask',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          question: 'what is in front of me',
          imageBase64: 'mockJpegBase64==',
          installId: 'test-install-id',
          lang: 'en-IN',
        }),
      })
    );
    expect(messages).toEqual([
      { text: 'There is a wooden desk in front of you.', priority: 'NORMAL' },
    ]);
  });
});

// ── Spoken string hygiene (no "tap", "click", "press the", "button") ─────────

describe('SpokenString hygiene – AskAiModule messages', () => {
  const BAD_PATTERNS = [/\btap\b/i, /\bclick\b/i, /\bpress the\b/i, /\bbutton\b/i];

  const SPOKEN_STRINGS = [
    "Online questions send your question, and sometimes a photo, to an online service. Please don't say personal details. Say yes to allow or no.",
    'Online questions are now on.',
    'Online questions are off.',
    'I did not hear that. Online questions are off for now.',
    'Online questions are off. Say "online questions on" in settings to enable.',
    'One moment.',
    "I can't answer that right now.",
    'Online questions are busy. Please try again later.',
    "I can't reach the internet. Online questions need a connection.",
    'That took too long. Please try again.',
    "I'm not sure.",
    'I need internet for the weather.',
  ];

  it.each(SPOKEN_STRINGS)('"%s" contains no tap/click/press/button', (s) => {
    for (const pat of BAD_PATTERNS) {
      expect(s).not.toMatch(pat);
    }
  });
});
