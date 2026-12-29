import * as http from 'http';
import {
  app,
  sanitizeAiResponse,
  buildWeatherSpeech,
  resetApiAskStateForTest,
} from '../backend/src/index';

function requestJson(
  server: http.Server,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; bodyText: string; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('Server not listening'));
      return;
    }
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(data) as Record<string, unknown>;
          } catch {
            // ignore non-JSON
          }
          resolve({ status: res.statusCode ?? 0, bodyText: data, json: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('sanitizeAiResponse', () => {
  it('strips markdown, links, bullets, and emojis', () => {
    const raw =
      '# Title\n- **Bold** and *italic* `code` 😊 https://example.com/page\nAnother line.';
    const cleaned = sanitizeAiResponse(raw);
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('*');
    expect(cleaned).not.toContain('#');
    expect(cleaned).not.toContain('`');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).not.toContain('😊');
    expect(cleaned).toContain('Bold and italic');
    expect(cleaned).toContain('Another line.');
  });

  it('caps output to at most 60 words', () => {
    const words = Array.from({ length: 90 }, (_, i) => `word${i}`).join(' ');
    const cleaned = sanitizeAiResponse(words);
    expect(cleaned.split(/\s+/).length).toBeLessThanOrEqual(61);
  });
});

describe('buildWeatherSpeech', () => {
  it('formats clear skies without rain or wind when low', () => {
    const speech = buildWeatherSpeech({
      tempC: 28,
      conditionCode: 0,
      windKph: 10,
      precipMm: 0,
      highC: 31,
      lowC: 22,
      rainChancePct: 20,
    });
    expect(speech).toBe('Near you it is 28 degrees and clear skies. High 31, low 22.');
  });

  it('adds rain chance when > 30% and wind when > 30 kph', () => {
    const speech = buildWeatherSpeech({
      tempC: 24,
      conditionCode: 61,
      windKph: 35,
      precipMm: 2.5,
      highC: 26,
      lowC: 19,
      rainChancePct: 70,
    });
    expect(speech).toContain('Near you it is 24 degrees and rain.');
    expect(speech).toContain('Chance of rain 70 percent.');
    expect(speech).toContain('Wind at 35 kilometres per hour.');
  });
});

describe('Backend /ask and /weather endpoints', () => {
  let server: http.Server;
  const origFetch = global.fetch;
  const origEnv = { ...process.env };

  beforeAll((done) => {
    server = app.listen(0, '127.0.0.1', done);
  });

  afterAll((done) => {
    global.fetch = origFetch;
    process.env = origEnv;
    server.close(done);
  });

  beforeEach(() => {
    process.env.ASK_ENABLED = 'true';
    process.env.ASK_DAILY_CAP = '50';
    process.env.ASK_API_KEY = 'SUPER_SECRET_GEMINI_KEY_XYZ';
  });

  it('returns 503 when kill switch ASK_ENABLED=false', async () => {
    process.env.ASK_ENABLED = 'false';
    const res = await requestJson(server, 'POST', '/ask', {
      question: 'What is the capital of India?',
      installId: 'test-kill-switch',
    });
    expect(res.status).toBe(503);
    expect(res.bodyText).not.toContain('SUPER_SECRET_GEMINI_KEY_XYZ');
  });

  it('returns 400 when question is missing or > 300 chars', async () => {
    const missing = await requestJson(server, 'POST', '/ask', {
      installId: 'test-bad-1',
    });
    expect(missing.status).toBe(400);

    const tooLong = await requestJson(server, 'POST', '/ask', {
      question: 'a'.repeat(301),
      installId: 'test-bad-2',
    });
    expect(tooLong.status).toBe(400);
  });

  it('enforces per-installId daily cap (429)', async () => {
    process.env.ASK_DAILY_CAP = '2';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'New Delhi.' }] } }],
      }),
    }) as unknown as typeof fetch;

    const r1 = await requestJson(server, 'POST', '/ask', {
      question: 'Capital of India?',
      installId: 'cap-user-1',
    });
    const r2 = await requestJson(server, 'POST', '/ask', {
      question: 'Capital of France?',
      installId: 'cap-user-1',
    });
    const r3 = await requestJson(server, 'POST', '/ask', {
      question: 'Capital of Japan?',
      installId: 'cap-user-1',
    });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });

  it('does not count 503 or 400 failures toward the daily cap', async () => {
    process.env.ASK_DAILY_CAP = '2';

    // Failed upstream (503) and bad input (400) should not consume cap
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'upstream error',
    }) as unknown as typeof fetch;

    const fail503 = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radio?',
      installId: 'cap-fail-user',
    });
    expect(fail503.status).toBe(503);

    const fail400 = await requestJson(server, 'POST', '/ask', {
      question: '',
      installId: 'cap-fail-user',
    });
    expect(fail400.status).toBe(400);

    // Now 2 real 200 responses must still succeed before 3rd hits 429
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'Marconi.' }] } }],
      }),
    }) as unknown as typeof fetch;

    const ok1 = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radio?',
      installId: 'cap-fail-user',
    });
    const ok2 = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented television?',
      installId: 'cap-fail-user',
    });
    const capped = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radar?',
      installId: 'cap-fail-user',
    });

    expect(ok1.status).toBe(200);
    expect(ok2.status).toBe(200);
    expect(capped.status).toBe(429);
  });

  it('never leaks ASK_API_KEY in success or error responses', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'upstream error',
    }) as unknown as typeof fetch;

    const errRes = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radio?',
      installId: 'leak-check-1',
    });
    expect(errRes.status).toBe(503);
    expect(errRes.bodyText).not.toContain('SUPER_SECRET_GEMINI_KEY_XYZ');
  });

  it('returns 400 on /weather with invalid coordinates', async () => {
    const res = await requestJson(server, 'GET', '/weather?lat=999&lon=0');
    expect(res.status).toBe(400);
  });

  it('returns 503 cleanly when ASK_API_KEY is empty or placeholder', async () => {
    process.env.ASK_API_KEY = '';
    const emptyRes = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radio?',
      installId: 'no-key-1',
    });
    expect(emptyRes.status).toBe(503);
    expect(emptyRes.json.error).toBe("I can't answer that right now.");

    process.env.ASK_API_KEY = 'your_gemini_api_key_here';
    const placeholderRes = await requestJson(server, 'POST', '/ask', {
      question: 'Who invented radio?',
      installId: 'no-key-2',
    });
    expect(placeholderRes.status).toBe(503);
  });

  it('uses ASK_MODEL env variable in Gemini request URL', async () => {
    process.env.ASK_MODEL = 'gemini-2.5-flash-lite';
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '42.' }] } }],
      }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const res = await requestJson(server, 'POST', '/ask', {
      question: 'What is the answer?',
      installId: 'model-test-1',
    });
    expect(res.status).toBe(200);
    expect(String(mockFetch.mock.calls[0][0])).toContain('/models/gemini-2.5-flash-lite:generateContent');
  });
});

function requestRaw(
  server: http.Server,
  method: string,
  path: string,
  payload: string,
  headers: Record<string, string>
): Promise<{ status: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('Server not listening'));
      return;
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          'Content-Length': String(Buffer.byteLength(payload)),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, bodyText: data });
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe('POST /api/ask', () => {
  let server: http.Server;
  const origEnv = { ...process.env };
  const origFetch = global.fetch;

  beforeAll((done) => {
    server = app.listen(0, '127.0.0.1', done);
  });

  afterAll((done) => {
    server.close(done);
  });

  beforeEach(() => {
    resetApiAskStateForTest();
    process.env = {
      ...origEnv,
      GEMINI_API_KEY: 'test-secret-key-not-real',
      GEMINI_MODEL: 'gemini-2.5-flash',
      ASK_ENABLED: 'true',
    };
  });

  afterEach(() => {
    process.env = { ...origEnv };
    global.fetch = origFetch;
  });

  it('rejects missing/empty or >300-char question with 400', async () => {
    const emptyRes = await requestJson(server, 'POST', '/api/ask', { question: '   ' });
    expect(emptyRes.status).toBe(400);

    const longRes = await requestJson(server, 'POST', '/api/ask', {
      question: 'a'.repeat(301),
    });
    expect(longRes.status).toBe(400);
  });

  it('rejects >300 KB imageBase64 with 413', async () => {
    const bigImage = Buffer.alloc(310 * 1024, 1).toString('base64');
    const res = await requestJson(server, 'POST', '/api/ask', {
      question: 'what is this',
      imageBase64: bigImage,
    });
    expect(res.status).toBe(413);
  });

  it('rejects disallowed Origin with 403 and non-JSON Content-Type with 415', async () => {
    const corsRes = await requestRaw(
      server,
      'POST',
      '/api/ask',
      JSON.stringify({ question: 'hello' }),
      { 'Content-Type': 'application/json', Origin: 'https://evil.example' }
    );
    expect(corsRes.status).toBe(403);

    const ctRes = await requestRaw(server, 'POST', '/api/ask', 'question=hello', {
      'Content-Type': 'text/plain',
    });
    expect(ctRes.status).toBe(415);
  });

  it('caches identical text-only questions for 60 s and does not leak API key', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'Bengaluru is the capital of Karnataka.' }] } }],
      }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const r1 = await requestJson(server, 'POST', '/api/ask', {
      question: 'What is the capital of Karnataka?',
      lang: 'en-IN',
    });
    const r2 = await requestJson(server, 'POST', '/api/ask', {
      question: 'what is the capital of karnataka?',
      lang: 'en-IN',
    });

    expect(r1.status).toBe(200);
    expect(r1.json.answer).toBe('Bengaluru is the capital of Karnataka.');
    expect(r2.status).toBe(200);
    expect(r2.json.answer).toBe('Bengaluru is the capital of Karnataka.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(r1.bodyText).not.toContain('test-secret-key-not-real');
    for (const call of logSpy.mock.calls) {
      const line = call.join(' ');
      expect(line).not.toContain('test-secret-key-not-real');
      expect(line).not.toContain('Karnataka');
    }
    logSpy.mockRestore();
  });

  it('retries once on 5xx and succeeds if retry returns 200', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Recovered answer.' }] } }],
        }),
      });
    global.fetch = mockFetch as unknown as typeof fetch;

    const res = await requestJson(server, 'POST', '/api/ask', { question: 'retry test' });
    expect(res.status).toBe(200);
    expect(res.json.answer).toBe('Recovered answer.');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('returns 504 on upstream timeout', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    const mockFetch = jest.fn().mockRejectedValue(abortErr);
    global.fetch = mockFetch as unknown as typeof fetch;

    const res = await requestJson(server, 'POST', '/api/ask', { question: 'timeout test' });
    expect(res.status).toBe(504);
    expect(res.json.error).toBe('timeout');
  });

  it('opens circuit breaker after 3 failures and returns 503 breaker_open', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    for (let i = 0; i < 3; i++) {
      const failRes = await requestJson(server, 'POST', '/api/ask', {
        question: `breaker fail ${i}`,
      });
      expect(failRes.status).toBe(503);
      expect(failRes.json.error).toBe('upstream_error');
    }

    const callsBeforeOpen = mockFetch.mock.calls.length;
    const openRes = await requestJson(server, 'POST', '/api/ask', { question: 'after open' });
    expect(openRes.status).toBe(503);
    expect(openRes.json.error).toBe('breaker_open');
    expect(mockFetch.mock.calls.length).toBe(callsBeforeOpen);
  });

  it('rate limits after 10 requests per minute per IP with 429', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'OK.' }] } }],
      }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    for (let i = 0; i < 10; i++) {
      const okRes = await requestJson(server, 'POST', '/api/ask', {
        question: `rate limit q ${i}`,
      });
      expect(okRes.status).toBe(200);
    }

    const limitedRes = await requestJson(server, 'POST', '/api/ask', {
      question: 'rate limit q 11',
    });
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.json.error).toBe('rate_limited');
  });
});
