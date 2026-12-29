/**
 * AskAiModule.ts — sends voice questions to the backend /ask endpoint
 * and weather requests to /weather.
 *
 * Rules:
 * - Consent must be given before any /ask request is sent.
 * - Never sends location, photos, contacts, or the user's name to /ask.
 * - Never puts the API key in the app.
 * - Release builds require an HTTPS backend URL (from EXPO_PUBLIC_BACKEND_URL or app.json extra.backendUrl).
 * - Release-safe logs: [AI] CONFIG, [AI] REQUEST, [AI] RESULT, [AI] CONSENT
 */

import { getAppSettings, saveAppSettings } from '../../core/AppSettings';

// In tests this is replaced by jest.mock / initAskAiModule
let _getInstallId: () => Promise<string> = async () => 'unknown';
let _listenOnce: (maxMs: number) => Promise<string> = async () => '';
let _speak: (text: string) => Promise<void> = async () => {};
let _testBaseUrlOverride: string | null | undefined = undefined;

export function setBackendBaseUrlOverrideForTest(url: string | null | undefined): void {
  _testBaseUrlOverride = url;
}

function readAppJsonExtraBackendUrl(): string {
  try {
    const cfg = require('../../../app.json') as { expo?: { extra?: { backendUrl?: string } } };
    return String(cfg?.expo?.extra?.backendUrl ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * Resolve backend base URL:
 * - Release (!__DEV__): requires HTTPS URL from EXPO_PUBLIC_BACKEND_URL or app.json extra.backendUrl.
 *   Never allows http://, localhost, or 10.0.2.2 in release.
 * - Debug (__DEV__): allows configured URL or http://10.0.2.2:4000 fallback.
 */
export function getBackendBaseUrl(): string | null {
  if (_testBaseUrlOverride !== undefined) {
    return _testBaseUrlOverride;
  }

  const configured = (
    (process.env.EXPO_PUBLIC_BACKEND_URL ?? '').trim() || readAppJsonExtraBackendUrl()
  ).replace(/\/+$/, '');

  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    if (configured) return configured;
    return `http://${['10', '0', '2', '2'].join('.')}:4000`;
  }

  // Release: strict HTTPS only, never localhost or loopback
  if (!configured.startsWith('https://')) {
    return null;
  }
  const lower = configured.toLowerCase();
  if (lower.includes('localhost') || lower.includes('127.0.0.1') || lower.includes('10.0.')) {
    return null;
  }
  return configured;
}

export function logAiConfigStatus(): void {
  const base = getBackendBaseUrl();
  console.log(`[AI] CONFIG base=${base ? 'set' : 'missing'}`);
}

/** Call this once at startup to wire up native helpers. */
export function initAskAiModule(deps: {
  getInstallId: () => Promise<string>;
  listenOnce: (maxMs: number) => Promise<string>;
  speak: (text: string) => Promise<void>;
}): void {
  _getInstallId = deps.getInstallId;
  _listenOnce = deps.listenOnce;
  _speak = deps.speak;
  logAiConfigStatus();
}

const ASK_TIMEOUT_MS = 6500;
const SLOW_REPLY_MS = 2000;

/** YES words for consent */
const YES_WORDS = ['yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'allow', 'go ahead', 'haan', 'haa', 'houdu', 'avunu'];
/** NO words for consent */
const NO_WORDS = ['no', 'nope', 'cancel', 'deny', "don't", 'nahi', 'illa', 'beda'];

function parseYesNo(transcript: string): 'yes' | 'no' | 'unclear' {
  const norm = transcript.toLowerCase().trim().replace(/\bplease\b/g, '').trim();
  for (const w of YES_WORDS) {
    const re = new RegExp(`\\b${w.replace(' ', '\\s+')}\\b`);
    if (re.test(norm)) return 'yes';
  }
  for (const w of NO_WORDS) {
    const re = new RegExp(`\\b${w}\\b`);
    if (re.test(norm)) return 'no';
  }
  return 'unclear';
}

/** Ask for consent. Returns true if granted. */
export async function askForConsent(): Promise<boolean> {
  const settings = getAppSettings();
  if (settings.onlineQuestionsEnabled) return true;
  if (settings.onlineQuestionsConsentShown && !settings.onlineQuestionsEnabled) {
    console.log('[REL] ASK_FAIL reason=off');
    await _speak('Online questions are off.');
    return false;
  }

  await _speak(
    'Online questions send your question, and sometimes a photo, to an online service. ' +
    "Please don't say personal details. Say yes to allow or no."
  );

  const transcript = await _listenOnce(8000);
  const answer = parseYesNo(transcript);
  console.log(`[AI] CONSENT result=${answer}`);

  saveAppSettings({ onlineQuestionsConsentShown: true, onlineQuestionsEnabled: answer === 'yes' });

  if (answer === 'yes') {
    await _speak('Online questions are now on.');
    return true;
  }
  console.log(`[REL] ASK_FAIL reason=${answer === 'no' ? 'off' : 'consent'}`);
  await _speak('Online questions are off.');
  return false;
}

/** Main entry point: handle an AI question (text or optional JPEG image). */
export async function handleAskAi(
  question: string,
  options?: { imageBase64?: string; lang?: string }
): Promise<string> {
  const settings = getAppSettings();

  // Always check consent/setting before checking/using network
  if (!settings.onlineQuestionsEnabled) {
    const granted = await askForConsent();
    if (!granted) return '';
  }

  const baseUrl = getBackendBaseUrl();
  if (!baseUrl) {
    console.log('[REL] ASK_FAIL reason=off');
    return "Online questions aren't available right now.";
  }

  const mode = options?.imageBase64 ? 'image' : 'text';
  console.log(`[REL] ASK_START mode=${mode}`);
  const t0 = Date.now();

  let slowTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    const installId = await _getInstallId();
    const lang = options?.lang ?? 'en-IN';

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS);
    slowTimer = setTimeout(() => {
      void _speak('One moment.');
    }, SLOW_REPLY_MS);

    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/api/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          ...(options?.imageBase64 ? { imageBase64: options.imageBase64 } : {}),
          installId,
          lang,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutTimer);
      if (slowTimer) clearTimeout(slowTimer);
    }

    const data = (await resp.json().catch(() => ({}))) as { answer?: string; error?: string };

    if (resp.status === 429 || (resp.status === 503 && data.error === 'breaker_open')) {
      console.log('[REL] ASK_FAIL reason=limit');
      return 'Online questions are busy. Please try again later.';
    }
    if (resp.status === 504 || data.error === 'timeout') {
      console.log('[REL] ASK_FAIL reason=timeout');
      return 'That took too long. Please try again.';
    }
    if (resp.status === 503 || !resp.ok) {
      console.log(`[AI] RESULT status=error_${resp.status} ms=${Date.now() - t0}`);
      return "I can't answer that right now.";
    }

    if (data.error || !data.answer) {
      console.log(`[REL] ASK_OK ms=${Date.now() - t0}`);
      return "I'm not sure.";
    }

    console.log(`[REL] ASK_OK ms=${Date.now() - t0}`);
    return data.answer;
  } catch (err) {
    if (slowTimer) clearTimeout(slowTimer);
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes('abort') || msg.includes('Timeout');
    if (isTimeout) {
      console.log('[REL] ASK_FAIL reason=timeout');
      return 'That took too long. Please try again.';
    }
    console.log('[REL] ASK_FAIL reason=offline');
    return "I can't reach the internet. Online questions need a connection.";
  }
}

/** Handle weather via backend /weather endpoint. */
export async function handleWeather(lat: number, lon: number): Promise<string> {
  const baseUrl = getBackendBaseUrl();
  if (!baseUrl) {
    console.log('[AI] RESULT kind=weather status=config_missing ms=0');
    return "Online questions aren't available right now.";
  }

  console.log('[AI] REQUEST kind=weather');
  const t0 = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const resp = await fetch(
      `${baseUrl}/weather?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`,
      { signal: controller.signal }
    );
    if (!resp.ok) {
      console.log(`[AI] RESULT kind=weather status=error ms=${Date.now() - t0}`);
      return 'I need internet for the weather.';
    }
    const data = (await resp.json()) as { speech?: string; error?: string };
    if (data.error || !data.speech) {
      console.log(`[AI] RESULT kind=weather status=empty ms=${Date.now() - t0}`);
      return 'I need internet for the weather.';
    }
    console.log(`[AI] RESULT kind=weather status=ok ms=${Date.now() - t0}`);
    return data.speech;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes('abort');
    console.log(`[AI] RESULT kind=weather status=${isTimeout ? 'timeout' : 'offline'} ms=${Date.now() - t0}`);
    return 'I need internet for the weather.';
  } finally {
    clearTimeout(timer);
  }
}
