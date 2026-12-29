import { getDateSpeech, getTimeSpeech } from '../src/modules/assistant/dateTime';
import { matchIntent, shouldRouteToAskAi } from '../src/core/intentMatcher';

// ── Date/Time Formatting ────────────────────────────────────────────────────

describe('getDateSpeech', () => {
  it('formats a normal date correctly', () => {
    const d = new Date('2026-11-29T12:00:00');
    const speech = getDateSpeech(d);
    expect(speech).toMatch(/Today is Sunday, 29 November 2026\./);
  });

  it('formats January 1st correctly', () => {
    const d = new Date('2027-01-01T06:00:00');
    const speech = getDateSpeech(d);
    expect(speech).toMatch(/Today is Friday, 1 January 2027\./);
  });

  it('formats December 31st correctly', () => {
    const d = new Date('2026-12-31T23:59:59');
    const speech = getDateSpeech(d);
    expect(speech).toMatch(/Today is Thursday, 31 December 2026\./);
  });
});

describe('getTimeSpeech', () => {
  it('formats noon correctly (12:00 PM)', () => {
    // Create a date at noon UTC; adjust for IST (+5:30)
    const d = new Date('2026-11-29T06:30:00Z'); // 12:00 IST
    const speech = getTimeSpeech(d);
    expect(speech).toMatch(/It is 12:00\s*PM\./i);
  });

  it('formats midnight correctly (12:00 AM)', () => {
    const d = new Date('2026-11-28T18:30:00Z'); // 00:00 IST
    const speech = getTimeSpeech(d);
    expect(speech).toMatch(/It is 12:00\s*AM\./i);
  });

  it('formats afternoon time', () => {
    const d = new Date('2026-11-29T11:15:00Z'); // 16:45 IST
    const speech = getTimeSpeech(d);
    expect(speech).toMatch(/It is 4:45\s*PM\./i);
  });

  it('formats morning time', () => {
    const d = new Date('2026-11-29T03:30:00Z'); // 09:00 IST
    const speech = getTimeSpeech(d);
    expect(speech).toMatch(/It is 9:00\s*AM\./i);
  });
});

// ── Intent Matching — New Intents ───────────────────────────────────────────

describe('matchIntent – new time/date/weather intents', () => {
  const cases: [string, string][] = [
    ['what time is it', 'query_time'],
    ["what's the time", 'query_time'],
    ['tell me the time', 'query_time'],
    ['what is the time', 'query_time'],
    ['what is the date', 'query_date'],
    ["what's the date", 'query_date'],
    ['what day is it', 'query_date'],
    ["today's date", 'query_date'],
    ['what is the weather', 'query_weather'],
    ["what's the weather", 'query_weather'],
    ['weather today', 'query_weather'],
    ['will it rain today', 'query_weather'],
    ['how hot is it', 'query_weather'],
  ];
  it.each(cases)('"%s" → %s', (phrase, expected) => {
    const result = matchIntent(phrase);
    expect(result.intent).toBe(expected);
    expect(result.confidence).toBeGreaterThanOrEqual(0.7);
  });
});

// ── Intent Matching — Existing Intents Must NOT Clash ───────────────────────

describe('matchIntent – existing intents still route correctly', () => {
  it('"what\'s around me" → describe_scene', () => {
    expect(matchIntent("what's around me").intent).toBe('describe_scene');
  });
  it('"what is around me" → describe_scene', () => {
    expect(matchIntent('what is around me').intent).toBe('describe_scene');
  });
  it('"detect objects" → detect_objects (NEVER ask_ai)', () => {
    const r = matchIntent('detect objects');
    expect(r.intent).toBe('detect_objects');
    expect(r.intent).not.toBe('ask_ai');
  });
  it('"find my phone" → detect_objects (NEVER ask_ai)', () => {
    const r = matchIntent('find my phone');
    expect(r.intent).toBe('detect_objects');
    expect(r.intent).not.toBe('ask_ai');
  });
  it('"navigate to the park" → navigate (NEVER ask_ai)', () => {
    const r = matchIntent('navigate to the park');
    expect(r.intent).toBe('navigate');
    expect(r.intent).not.toBe('ask_ai');
  });
  it('"what are my settings" → settings', () => {
    expect(matchIntent('what are my settings').intent).toBe('settings');
  });
  it('"read text" → read_text', () => {
    expect(matchIntent('read text').intent).toBe('read_text');
  });
  it('"check currency" → check_currency', () => {
    expect(matchIntent('check currency').intent).toBe('check_currency');
  });
});

// ── ask_ai is never returned by matchIntent (it's a VC fallback) ─────────────

describe('shouldRouteToAskAi – strict guard against commands & near-commands', () => {
  const neverAiPhrases = [
    'detect objects',
    'detect object',
    "what's around me",
    'what is around me',
    'what around me please',
    "what's on the table",
    'what is on the table now',
    'find my phone',
    'where is my phone',
    'read text',
    'what does this sign say',
    'check currency',
    'navigate to central park',
    'what are my settings',
    'turn off vibration',
    'what time is it',
    'what is the weather',
    'ask me', // < 4 words & no question word
    'tell me something nice', // no question word
  ];

  it.each(neverAiPhrases)('"%s" NEVER routes to ask_ai', (phrase) => {
    const matched = matchIntent(phrase);
    expect(shouldRouteToAskAi(phrase, matched)).toBe(false);
  });

  const validAiPhrases = [
    'who invented the telephone',
    'ask netra why is the sky blue',
    'how many planets are in the solar system',
  ];

  it.each(validAiPhrases)('"%s" routes to ask_ai', (phrase) => {
    const matched = matchIntent(phrase);
    expect(shouldRouteToAskAi(phrase, matched)).toBe(true);
  });
});
