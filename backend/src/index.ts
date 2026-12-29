import express, { NextFunction, Request, Response } from 'express';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';

dotenv.config();

const app = express();
const port = process.env.PORT || 4000;

// Helmet-style security headers; CORS intentionally closed for browsers.
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  next();
});

app.use('/ask', express.json({ limit: '2kb' }));
app.use('/api/ask', express.json({ limit: '450kb' }));
app.use(express.json({ limit: '16kb' }));

// ─── Health check ─────────────────────────────────────────────────────────────

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'NETRA backend proxy' });
});

// ─── Legacy placeholder endpoints ────────────────────────────────────────────

app.post('/api/scene', async (req: Request, res: Response) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Missing prompt' });
  return res.json({ description: 'Scene proxy endpoint ready.', cached: false });
});

app.post('/api/navigate', async (req: Request, res: Response) => {
  const { destination } = req.body;
  if (!destination) return res.status(400).json({ error: 'Missing destination' });
  return res.json({ route: 'Navigation proxy endpoint ready.' });
});

// ─── /ask endpoint ────────────────────────────────────────────────────────────

const MAX_QUESTION_LEN = 300;
const ASK_TIMEOUT_MS = 8000;

function getGeminiApiKey(): string {
  const candidates = [process.env.GEMINI_API_KEY, process.env.ASK_API_KEY];
  for (const raw of candidates) {
    const k = (raw ?? '').trim();
    if (k && k !== 'your_gemini_api_key_here') return k;
  }
  return '';
}

function isAskEnabled(): boolean {
  return process.env.ASK_ENABLED !== 'false' && getGeminiApiKey().length > 0;
}

function getAskModel(): string {
  return (process.env.GEMINI_MODEL ?? process.env.ASK_MODEL ?? '').trim() || 'gemini-2.5-flash';
}

function getAskDailyCap(): number {
  return parseInt(process.env.ASK_DAILY_CAP ?? '50', 10);
}

// Per-IP rate limit: max 60 requests per 15 minutes
const askIpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({ error: 'Too many requests. Please wait.' });
  },
});

// Per-installId daily cap (in-memory; resets on restart)
const installIdDailyCounts = new Map<string, { count: number; date: string }>();

function getTodayStr(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD UTC
}

function isInstallIdUnderCap(installId: string): boolean {
  const today = getTodayStr();
  const rec = installIdDailyCounts.get(installId);
  if (!rec || rec.date !== today) {
    return true;
  }
  return rec.count < getAskDailyCap();
}

function incrementInstallIdCap(installId: string): void {
  const today = getTodayStr();
  const rec = installIdDailyCounts.get(installId);
  if (!rec || rec.date !== today) {
    installIdDailyCounts.set(installId, { count: 1, date: today });
    return;
  }
  rec.count++;
}

// Sanitize AI response: strip markdown, links, emojis, limit ~60 words
export function sanitizeAiResponse(raw: string): string {
  let text = raw;
  // Strip markdown bold/italic/headers/code
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2');
  text = text.replace(/(\*|_)(.*?)\1/g, '$2');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/`{1,3}[^`]*`{1,3}/g, '');
  // Strip URLs
  text = text.replace(/https?:\/\/\S+/g, '');
  // Strip emojis (basic range)
  text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  // Strip bullet/list markers
  text = text.replace(/^[\s]*[-*•]\s+/gm, '');
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();
  // Limit to ~60 words
  const words = text.split(' ');
  if (words.length > 60) {
    text = words.slice(0, 60).join(' ');
    // End on a sentence boundary if possible
    const lastDot = text.lastIndexOf('.');
    if (lastDot > text.length * 0.6) {
      text = text.slice(0, lastDot + 1);
    } else {
      text = text + '.';
    }
  }
  return text;
}

const ASK_SYSTEM_INSTRUCTION =
  'You are a helpful assistant for a blind user. Reply in 1 to 3 sentences, at most 60 words. ' +
  'Use plain spoken language with no markdown, no lists, no bullet points, no links. ' +
  'Never give medical, legal, safety, or walking guidance. ' +
  'You have no access to live weather, current date, or current time; if asked for those, say you do not have live access. ' +
  'If you are unsure, say "I\'m not sure." Reply in the same language the question is asked in.';

async function callGemini(question: string, timeoutMs: number): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_KEY');

  const model = getAskModel();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent` +
      `?key=${apiKey}`;
    const body = {
      system_instruction: { parts: [{ text: ASK_SYSTEM_INSTRUCTION }] },
      contents: [{ role: 'user', parts: [{ text: question }] }],
      generationConfig: { maxOutputTokens: 512, temperature: 0.5 },
    };
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`GEMINI_${resp.status}: ${errText.slice(0, 80)}`);
    }
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return sanitizeAiResponse(text);
  } finally {
    clearTimeout(timer);
  }
}

app.post('/ask', askIpRateLimit, async (req: Request, res: Response) => {
  if (req.headers.origin) {
    return res.status(403).json({ error: 'Browser requests are not allowed.' });
  }
  const ct = String(req.headers['content-type'] ?? '');
  if (!ct.toLowerCase().includes('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json.' });
  }
  if (!isAskEnabled()) {
    return res.status(503).json({ error: "I can't answer that right now." });
  }

  const { question, installId, lang } = req.body as {
    question?: unknown;
    installId?: unknown;
    lang?: unknown;
  };

  if (typeof question !== 'string' || question.trim().length === 0) {
    return res.status(400).json({ error: 'Missing question.' });
  }
  if (question.length > MAX_QUESTION_LEN) {
    return res.status(400).json({ error: 'Question too long.' });
  }
  if (typeof installId !== 'string' || !installId) {
    return res.status(400).json({ error: 'Missing installId.' });
  }
  // lang is optional, default en-IN
  const safeLang = typeof lang === 'string' ? lang.slice(0, 10) : 'en-IN';
  void safeLang; // used in system instruction implicitly via question language

  if (!isInstallIdUnderCap(installId)) {
    return res.status(429).json({ error: 'Daily limit reached. Try again tomorrow.' });
  }

  // Log only counts, never question/answer text
  console.log(`[AI] REQUEST kind=ask installId_len=${String(installId).length}`);
  const t0 = Date.now();

  try {
    const answer = await callGemini(question.trim(), ASK_TIMEOUT_MS);
    incrementInstallIdCap(installId);
    if (!answer) {
      console.log(`[AI] RESULT status=empty ms=${Date.now() - t0}`);
      return res.json({ answer: "I'm not sure." });
    }
    console.log(`[AI] RESULT status=ok ms=${Date.now() - t0}`);
    return res.json({ answer });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes('abort') || msg.includes('Timeout');
    console.log(`[AI] RESULT status=${isTimeout ? 'timeout' : 'error'} ms=${Date.now() - t0}`);
    return res.status(503).json({ error: "I can't answer that right now." });
  }
});

// ─── /api/ask endpoint (text + optional JPEG image) ───────────────────────────

const API_ASK_TIMEOUT_MS = 6000;
const API_ASK_MAX_IMAGE_BYTES = 300 * 1024;
const API_ASK_CACHE_TTL_MS = 60 * 1000;
const BREAKER_FAIL_THRESHOLD = 3;
const BREAKER_OPEN_MS = 30 * 1000;

const API_ASK_SYSTEM_INSTRUCTION =
  'You help a blind user. Answer in at most 2 short spoken sentences, plain words, no lists, no markdown, no emojis. ' +
  'If you are not sure, say so. Never give medical, legal or safety-critical instructions as certain facts. ' +
  'Never say you can see things not in the image.';

const apiAskIpRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({ error: 'rate_limited' });
  },
});

const apiAskCache = new Map<string, { answer: string; expiresAt: number }>();
let breakerFailures = 0;
let breakerOpenUntil = 0;

export function resetApiAskStateForTest(): void {
  apiAskCache.clear();
  breakerFailures = 0;
  breakerOpenUntil = 0;
  apiAskIpRateLimit.resetKey('127.0.0.1');
  apiAskIpRateLimit.resetKey('::ffff:127.0.0.1');
  apiAskIpRateLimit.resetKey('::1');
}

async function callGeminiApiAsk(
  question: string,
  imageBase64: string | undefined,
  lang: string | undefined,
  timeoutMs: number
): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('NO_KEY');

  const model = getAskModel();
  const promptText = lang && lang !== 'en-IN' ? `${question} (Reply in ${lang})` : question;
  const parts: Array<Record<string, unknown>> = [{ text: promptText }];
  if (imageBase64) {
    parts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: imageBase64,
      },
    });
  }

  const doFetch = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent` +
        `?key=${apiKey}`;
      return await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: API_ASK_SYSTEM_INSTRUCTION }] },
          contents: [{ role: 'user', parts }],
          generationConfig: { maxOutputTokens: 120, temperature: 0.2 },
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let resp = await doFetch();
  if (resp.status >= 500 && resp.status < 600) {
    resp = await doFetch(); // one retry on 5xx
  }
  if (!resp.ok) {
    throw new Error(`GEMINI_${resp.status}`);
  }
  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  return sanitizeAiResponse(text);
}

app.post('/api/ask', apiAskIpRateLimit, async (req: Request, res: Response) => {
  if (req.headers.origin) {
    return res.status(403).json({ error: 'forbidden_origin' });
  }
  const ct = String(req.headers['content-type'] ?? '');
  if (!ct.toLowerCase().includes('application/json')) {
    return res.status(415).json({ error: 'unsupported_media_type' });
  }
  if (!isAskEnabled()) {
    return res.status(503).json({ error: 'service_unavailable' });
  }

  const { question, imageBase64, lang } = req.body as {
    question?: unknown;
    imageBase64?: unknown;
    lang?: unknown;
  };

  if (typeof question !== 'string' || question.trim().length === 0) {
    return res.status(400).json({ error: 'invalid_question' });
  }
  if (question.trim().length > MAX_QUESTION_LEN) {
    return res.status(400).json({ error: 'question_too_long' });
  }

  let cleanImage: string | undefined;
  if (imageBase64 !== undefined) {
    if (typeof imageBase64 !== 'string' || imageBase64.length === 0) {
      return res.status(400).json({ error: 'invalid_image' });
    }
    const stripped = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const approxBytes = Math.floor((stripped.length * 3) / 4);
    if (approxBytes > API_ASK_MAX_IMAGE_BYTES) {
      return res.status(413).json({ error: 'image_too_large' });
    }
    cleanImage = stripped;
  }

  const cleanLang = typeof lang === 'string' ? lang.slice(0, 12) : undefined;
  const mode = cleanImage ? 'image' : 'text';
  const normalizedQ = question.trim();

  // 60 s cache for identical text-only questions
  if (!cleanImage) {
    const cacheKey = `${cleanLang ?? 'en'}:${normalizedQ.toLowerCase()}`;
    const cached = apiAskCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      console.log(`[AI] API_ASK status=200 ms=0 mode=text cache=hit`);
      return res.json({ answer: cached.answer });
    }
  }

  // Circuit breaker check
  if (Date.now() < breakerOpenUntil) {
    console.log(`[AI] API_ASK status=503 ms=0 mode=${mode} cache=miss reason=breaker_open`);
    return res.status(503).json({ error: 'breaker_open' });
  }

  const t0 = Date.now();
  try {
    const answer = (await callGeminiApiAsk(normalizedQ, cleanImage, cleanLang, API_ASK_TIMEOUT_MS)) || "I'm not sure.";
    breakerFailures = 0;
    breakerOpenUntil = 0;

    if (!cleanImage) {
      const cacheKey = `${cleanLang ?? 'en'}:${normalizedQ.toLowerCase()}`;
      apiAskCache.set(cacheKey, { answer, expiresAt: Date.now() + API_ASK_CACHE_TTL_MS });
    }

    console.log(`[AI] API_ASK status=200 ms=${Date.now() - t0} mode=${mode} cache=miss`);
    return res.json({ answer });
  } catch (err) {
    breakerFailures++;
    if (breakerFailures >= BREAKER_FAIL_THRESHOLD) {
      breakerOpenUntil = Date.now() + BREAKER_OPEN_MS;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes('abort') || msg.includes('Timeout');
    console.log(
      `[AI] API_ASK status=${isTimeout ? 504 : 503} ms=${Date.now() - t0} mode=${mode} cache=miss`
    );
    return res.status(isTimeout ? 504 : 503).json({
      error: isTimeout ? 'timeout' : 'upstream_error',
    });
  }
});

// ─── /weather endpoint ────────────────────────────────────────────────────────
// Provider is switchable via WEATHER_PROVIDER env var.
// Coordinates are rounded to ~5 km before sending to provider.
// Answers are cached 15 minutes by rounded lat/lon.
// Never logs coordinates.

const WEATHER_PROVIDER = process.env.WEATHER_PROVIDER ?? 'met_norway';
const WEATHER_API_KEY = process.env.WEATHER_API_KEY ?? '';
const WEATHER_TIMEOUT_MS = 6000;

// 5 km ≈ 0.045 degrees; round to 1 decimal place (≈11 km, coarser = more cache hits, still private)
function roundCoord(val: number): number {
  return Math.round(val * 10) / 10;
}

interface WeatherCache {
  speech: string;
  expiresAt: number;
}
const weatherCache = new Map<string, WeatherCache>();

function getCacheKey(lat: number, lon: number): string {
  return `${roundCoord(lat)},${roundCoord(lon)}`;
}

interface WeatherData {
  tempC: number;
  conditionCode: number; // WMO weather code
  windKph: number;
  precipMm: number; // hourly precipitation (mm)
  highC: number;
  lowC: number;
  rainChancePct: number;
}

function wmoToDescription(code: number): string {
  if (code === 0) return 'clear skies';
  if (code <= 2) return 'partly cloudy';
  if (code === 3) return 'overcast';
  if (code <= 9) return 'foggy';
  if (code <= 19) return 'drizzle';
  if (code <= 29) return 'light rain';
  if (code <= 39) return 'snow';
  if (code <= 49) return 'fog';
  if (code <= 59) return 'drizzle';
  if (code <= 69) return 'rain';
  if (code <= 79) return 'snow';
  if (code <= 84) return 'rain showers';
  if (code <= 94) return 'thunderstorms';
  return 'stormy';
}

export function buildWeatherSpeech(data: WeatherData): string {
  const condition = wmoToDescription(data.conditionCode);
  const temp = Math.round(data.tempC);
  const high = Math.round(data.highC);
  const low = Math.round(data.lowC);
  const rain = Math.round(data.rainChancePct);
  const wind = Math.round(data.windKph);

  let speech = `Near you it is ${temp} degrees and ${condition}. High ${high}, low ${low}.`;

  if (rain > 30) {
    speech += ` Chance of rain ${rain} percent.`;
  }
  if (data.windKph > 30) {
    speech += ` Wind at ${wind} kilometres per hour.`;
  }
  return speech;
}

async function fetchMetNorway(lat: number, lon: number): Promise<WeatherData> {
  const contact = (process.env.APP_CONTACT ?? '').trim();
  if (!contact || contact.includes('example.com')) {
    throw new Error('NO_APP_CONTACT');
  }
  const rLat = roundCoord(lat);
  const rLon = roundCoord(lon);
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${rLat}&lon=${rLon}`;
  const userAgent = `NetraApp/1.0 ${contact}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': userAgent },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`MET_${resp.status}`);
    const data = (await resp.json()) as {
      properties?: {
        timeseries?: Array<{
          data?: {
            instant?: { details?: { air_temperature?: number; wind_speed?: number } };
            next_1_hours?: { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number } };
            next_6_hours?: { details?: { air_temperature_max?: number; air_temperature_min?: number } };
          };
        }>;
      };
    };
    const ts = data.properties?.timeseries ?? [];
    const current = ts[0]?.data;
    const tempC = current?.instant?.details?.air_temperature ?? 20;
    const windMs = current?.instant?.details?.wind_speed ?? 0;
    const windKph = Math.round(windMs * 3.6);
    const precipMm = current?.next_1_hours?.details?.precipitation_amount ?? 0;

    // Map symbol_code to WMO-like code
    const symbol = current?.next_1_hours?.summary?.symbol_code ?? 'cloudy';
    let conditionCode = 3;
    if (symbol.includes('clearsky') || symbol.includes('fair')) conditionCode = 0;
    else if (symbol.includes('partlycloudy')) conditionCode = 2;
    else if (symbol.includes('rain') && symbol.includes('thunder')) conditionCode = 90;
    else if (symbol.includes('thunder')) conditionCode = 90;
    else if (symbol.includes('heavyrain')) conditionCode = 65;
    else if (symbol.includes('rain') || symbol.includes('drizzle')) conditionCode = 61;
    else if (symbol.includes('snow')) conditionCode = 71;
    else if (symbol.includes('fog')) conditionCode = 45;

    // Find max/min for the next 6 hours
    const highC = current?.next_6_hours?.details?.air_temperature_max ?? tempC + 2;
    const lowC = current?.next_6_hours?.details?.air_temperature_min ?? tempC - 2;

    // Rain chance: if precip > 0.5 mm in next hour → ~70%, > 0.1 → 40%, else look at symbol
    let rainChancePct = 0;
    if (precipMm > 0.5) rainChancePct = 70;
    else if (precipMm > 0.1) rainChancePct = 40;
    else if (symbol.includes('rain') || symbol.includes('shower')) rainChancePct = 50;

    return { tempC, conditionCode, windKph, precipMm, highC, lowC, rainChancePct };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWeatherApi(lat: number, lon: number): Promise<WeatherData> {
  if (!WEATHER_API_KEY) throw new Error('NO_WEATHER_KEY');
  const rLat = roundCoord(lat);
  const rLon = roundCoord(lon);
  const url =
    `https://api.weatherapi.com/v1/forecast.json?key=${WEATHER_API_KEY}` +
    `&q=${rLat},${rLon}&days=1&aqi=no&alerts=no`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`WAPI_${resp.status}`);
    const data = (await resp.json()) as {
      current?: {
        temp_c?: number;
        condition?: { code?: number };
        wind_kph?: number;
        precip_mm?: number;
      };
      forecast?: {
        forecastday?: Array<{
          day?: {
            maxtemp_c?: number;
            mintemp_c?: number;
            daily_chance_of_rain?: number;
          };
        }>;
      };
    };
    const cur = data.current ?? {};
    const day = data.forecast?.forecastday?.[0]?.day ?? {};
    const tempC = cur.temp_c ?? 25;
    const windKph = cur.wind_kph ?? 0;
    const precipMm = cur.precip_mm ?? 0;
    // WeatherAPI condition codes → approximate WMO
    const wapiCode = cur.condition?.code ?? 1000;
    let conditionCode = 3;
    if (wapiCode === 1000) conditionCode = 0;
    else if ([1003, 1006].includes(wapiCode)) conditionCode = 2;
    else if ([1183, 1186, 1189, 1192, 1195, 1240, 1243, 1246].includes(wapiCode)) conditionCode = 61;
    else if ([1273, 1276, 1279, 1282].includes(wapiCode)) conditionCode = 90;
    else if ([1210, 1213, 1216, 1219, 1222, 1225].includes(wapiCode)) conditionCode = 71;
    const highC = day.maxtemp_c ?? tempC + 2;
    const lowC = day.mintemp_c ?? tempC - 2;
    const rainChancePct = day.daily_chance_of_rain ?? 0;
    return { tempC, conditionCode, windKph, precipMm, highC, lowC, rainChancePct };
  } finally {
    clearTimeout(timer);
  }
}

app.get('/weather', async (req: Request, res: Response) => {
  const latRaw = parseFloat(String(req.query.lat ?? ''));
  const lonRaw = parseFloat(String(req.query.lon ?? ''));

  if (isNaN(latRaw) || isNaN(lonRaw) || Math.abs(latRaw) > 90 || Math.abs(lonRaw) > 180) {
    return res.status(400).json({ error: 'Invalid coordinates.' });
  }

  const cacheKey = getCacheKey(latRaw, lonRaw);
  const cached = weatherCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({ speech: cached.speech, cached: true });
  }

  // Log only status, never coordinates
  console.log(`[AI] REQUEST kind=weather provider=${WEATHER_PROVIDER}`);
  const t0 = Date.now();

  try {
    let data: WeatherData;
    if (WEATHER_PROVIDER === 'weatherapi') {
      data = await fetchWeatherApi(latRaw, lonRaw);
    } else {
      data = await fetchMetNorway(latRaw, lonRaw);
    }
    const speech = buildWeatherSpeech(data);
    weatherCache.set(cacheKey, { speech, expiresAt: Date.now() + 15 * 60 * 1000 });
    console.log(`[AI] RESULT kind=weather status=ok ms=${Date.now() - t0}`);
    return res.json({ speech, cached: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes('abort');
    console.log(`[AI] RESULT kind=weather status=${isTimeout ? 'timeout' : 'error'} ms=${Date.now() - t0}`);
    return res.status(503).json({ error: 'I need internet for the weather.' });
  }
});

// ─── Start server ─────────────────────────────────────────────────────────────

if (require.main === module) {
  const hasKey = Boolean((process.env.ASK_API_KEY ?? '').trim()) && process.env.ASK_API_KEY !== 'your_gemini_api_key_here';
  const hasContact = Boolean((process.env.APP_CONTACT ?? '').trim()) && !String(process.env.APP_CONTACT).includes('example.com');
  console.log(
    `[AI] SERVER_INIT ask_enabled=${isAskEnabled()} model=${getAskModel()} weather_provider=${WEATHER_PROVIDER} app_contact=${hasContact ? 'set' : 'missing'}`
  );
  if (!hasKey) {
    console.warn('[AI] STARTUP_CHECK ASK_API_KEY is missing; /ask will refuse requests with 503.');
  }
  if (WEATHER_PROVIDER === 'met_norway' && !hasContact) {
    console.warn('[AI] STARTUP_CHECK APP_CONTACT is missing; /weather (met_norway) requires a real contact.');
  }
  app.listen(port, () => {
    console.log(`NETRA backend proxy listening on port ${port}`);
  });
}

// app is used by tests via import; sanitizeAiResponse and buildWeatherSpeech are already exported above.
export { app };
