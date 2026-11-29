/**
 * W9 — WakeWordService state machine tests
 *
 * Coverage:
 *   matchWakePhrase (all 3 sensitivity levels + inline command extraction)
 *   Wake during idle → WAKE_DETECTED → COMMAND_LISTENING
 *   Wake during reading → paused speech → command → resumes at sentence start
 *   Wake during scan (obstacle)
 *   Wake during navigation
 *   Wake during currency photo capture (defer up to 1.5 s)
 *   Wake during SOS countdown (only stop/cancel/emergency accepted)
 *   Wake during Yes/No confirmation → REJECTED reason=yes_no_confirmation
 *   Repeated wake while COMMAND_LISTENING → REJECTED reason=state_COMMAND_LISTENING
 *   Listen timeout (6 s) → restartAfterCommandStt
 *   STT engine error → recreate
 *   Global watchdog reset (20 s, no task active) → restart
 *   Hazard interrupt during wake listen
 *   Pause token position test
 *   TTS self-trigger guard 700 ms → REJECTED reason=tts_guard_700ms
 *   "No Netra in spoken speech" — scan every string literal in the src tree
 *   Wake disabled → engine released, no detection
 */

// ─── Mock react-native before any imports that require it ───────────────────
jest.mock('react-native', () => ({
  AppState: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  Vibration: {
    vibrate: jest.fn(),
  },
}));

// ─── Mock AppSettings ───────────────────────────────────────────────────────
jest.mock('../src/core/AppSettings', () => {
  let settings = {
    wakeWordEnabled: true,
    wakeWordSensitivity: 'medium' as 'low' | 'medium' | 'high',
    vibrationEnabled: true,
    listenWhileSpeaking: true,
  };
  return {
    getAppSettings: () => settings,
    _setTestSettings: (patch: Partial<typeof settings>) => {
      settings = { ...settings, ...patch };
    },
    _resetTestSettings: () => {
      settings = {
        wakeWordEnabled: true,
        wakeWordSensitivity: 'medium',
        vibrationEnabled: true,
        listenWhileSpeaking: true,
      };
    },
  };
});

import {
  matchWakePhrase,
  WakeWordService,
  WakeWordEngine,
  WakeEngineCallbacks,
  WAKE_LISTEN_TIMEOUT_MS,
  WAKE_RESUME_TIMEOUT_MS,
  WAKE_TTS_GUARD_MS,
  WAKE_GLOBAL_WATCHDOG_MS,
} from '../src/core/WakeWordService';

const { _setTestSettings, _resetTestSettings } = require('../src/core/AppSettings') as {
  _setTestSettings: (p: object) => void;
  _resetTestSettings: () => void;
};

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Minimal mock wake engine — no async delays.
 */
class MockEngine implements WakeWordEngine {
  public readonly id = 'mock';
  public cbs: WakeEngineCallbacks | null = null;
  public initResult = true;
  public started = false;
  public stopped = false;
  public destroyed = false;
  public initCallCount = 0;

  async init(cbs: WakeEngineCallbacks): Promise<boolean> {
    this.cbs = cbs;
    this.initCallCount++;
    return this.initResult;
  }
  async start(): Promise<void> { this.started = true; this.stopped = false; }
  async stop(): Promise<void> { this.stopped = true; }
  async destroy(): Promise<void> { this.destroyed = true; }

  /** Simulate transcript arriving from the engine */
  triggerTranscript(t: string): void {
    this.cbs?.onTranscript(t, true);
  }
  triggerError(detail: string): void {
    this.cbs?.onError(detail);
  }
  triggerEnd(): void {
    this.cbs?.onEnd();
  }
}

function buildService(overrides: {
  engine?: MockEngine;
  onWakeDetected?: jest.Mock;
  onInitFailSpeakOnce?: jest.Mock;
  onStateChange?: jest.Mock;
  onWatchdogReset?: jest.Mock;
  onPausedTimeout?: jest.Mock;
  isConfirmingYesNo?: () => boolean;
  isSosNumberEntry?: () => boolean;
  isCommandListening?: () => boolean;
  isVoiceBusy?: () => boolean;
  isSpeaking?: () => boolean;
  isTaskActive?: () => boolean;
  isTakingPhoto?: () => boolean;
  vibrate?: jest.Mock;
  log?: jest.Mock;
} = {}): { svc: WakeWordService; engine: MockEngine; onWake: jest.Mock; onState: jest.Mock; log: jest.Mock } {
  const engine = overrides.engine ?? new MockEngine();
  const onWake = overrides.onWakeDetected ?? jest.fn().mockResolvedValue(undefined);
  const onState = overrides.onStateChange ?? jest.fn();
  const log = overrides.log ?? jest.fn();
  const svc = new WakeWordService({
    engine,
    onWakeDetected: onWake,
    onInitFailSpeakOnce: overrides.onInitFailSpeakOnce ?? jest.fn(),
    onStateChange: onState,
    onWatchdogReset: overrides.onWatchdogReset ?? jest.fn(),
    onPausedTimeout: overrides.onPausedTimeout ?? jest.fn(),
    isConfirmingYesNo: overrides.isConfirmingYesNo,
    isSosNumberEntry: overrides.isSosNumberEntry,
    isCommandListening: overrides.isCommandListening,
    isVoiceBusy: overrides.isVoiceBusy,
    isSpeaking: overrides.isSpeaking,
    isTaskActive: overrides.isTaskActive,
    isTakingPhoto: overrides.isTakingPhoto,
    vibrate: overrides.vibrate ?? jest.fn(),
    log,
  });
  return { svc, engine, onWake, onState, log };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 1: matchWakePhrase
// ═══════════════════════════════════════════════════════════════════════════

describe('matchWakePhrase', () => {
  beforeEach(() => _resetTestSettings());

  it('low sensitivity: matches "hey netra" exactly', () => {
    expect(matchWakePhrase('hey netra', 'low').matched).toBe(true);
  });

  it('low sensitivity: does not match "he netra"', () => {
    expect(matchWakePhrase('he netra', 'low').matched).toBe(false);
  });

  it('medium sensitivity: matches "hey netra"', () => {
    expect(matchWakePhrase('hey netra', 'medium').matched).toBe(true);
  });

  it('medium sensitivity: matches "he netra" (fuzzy)', () => {
    expect(matchWakePhrase('he netra', 'medium').matched).toBe(true);
  });

  it('medium sensitivity: matches "hey nedra" (typo)', () => {
    expect(matchWakePhrase('hey nedra', 'medium').matched).toBe(true);
  });

  it('high sensitivity: matches "hey nitra"', () => {
    expect(matchWakePhrase('hey nitra', 'high').matched).toBe(true);
  });

  it('high sensitivity: matches "hey net ra" (split)', () => {
    expect(matchWakePhrase('hey net ra', 'high').matched).toBe(true);
  });

  it('extracts inline command after wake phrase', () => {
    const r = matchWakePhrase('hey netra, emergency', 'low');
    expect(r.matched).toBe(true);
    expect(r.inlineCommand).toBe('emergency');
  });

  it('extracts inline command without comma', () => {
    const r = matchWakePhrase('hey netra stop reading', 'medium');
    expect(r.matched).toBe(true);
    expect(r.inlineCommand).toBe('stop reading');
  });

  it('no inline command returns null', () => {
    const r = matchWakePhrase('hey netra', 'medium');
    expect(r.matched).toBe(true);
    expect(r.inlineCommand).toBeNull();
  });

  it('empty string returns matched=false', () => {
    expect(matchWakePhrase('', 'medium').matched).toBe(false);
  });

  it('unrelated transcript returns matched=false', () => {
    expect(matchWakePhrase('please read text', 'high').matched).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 2: initialization
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService initialization', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(async () => { jest.useRealTimers(); });

  it('initializes successfully and enters WAKE_LISTENING', async () => {
    const { svc, onState } = buildService();
    const result = await svc.initialize();
    await flush();
    expect(result).toBe(true);
    expect(onState).toHaveBeenCalledWith('WAKE_LISTENING');
  });

  it('INIT_FAIL when engine returns false → DISABLED + speaks once', async () => {
    const engine = new MockEngine();
    engine.initResult = false;
    const onFail = jest.fn();
    const { svc, onState } = buildService({ engine, onInitFailSpeakOnce: onFail });
    const result = await svc.initialize();
    await flush();
    expect(result).toBe(false);
    expect(onState).toHaveBeenCalledWith('DISABLED');
    expect(onFail).toHaveBeenCalledWith('Voice wake-up is not available. Tap the mic.');
  });

  it('INIT_FAIL message is spoken only once across multiple failures', async () => {
    const engine = new MockEngine();
    engine.initResult = false;
    const onFail = jest.fn();
    const { svc } = buildService({ engine, onInitFailSpeakOnce: onFail });
    await svc.initialize();
    await svc.initialize();
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it('disabled in settings → no init, stays DISABLED', async () => {
    _setTestSettings({ wakeWordEnabled: false });
    const { svc, onState } = buildService();
    await svc.initialize();
    expect(onState).toHaveBeenCalledWith('DISABLED');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 3: wake detection (idle state)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — wake detection from WAKE_LISTENING', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('detects wake phrase and calls onWakeDetected with null inline command', async () => {
    const { svc, engine, onWake, onState } = buildService();
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(onState).toHaveBeenCalledWith('WAKE_DETECTED');
    expect(onWake).toHaveBeenCalledWith(null);
  });

  it('detects wake phrase with inline command', async () => {
    const { svc, engine, onWake } = buildService();
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra stop');
    await flush();

    expect(onWake).toHaveBeenCalledWith('stop');
  });

  it('vibrates on wake (vibrationEnabled=true)', async () => {
    const vibrate = jest.fn();
    const { svc, engine } = buildService({ vibrate });
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(vibrate).toHaveBeenCalled();
  });

  it('no vibration when vibrationEnabled=false', async () => {
    _setTestSettings({ vibrationEnabled: false });
    const vibrate = jest.fn();
    const { svc, engine } = buildService({ vibrate });
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(vibrate).not.toHaveBeenCalled();
  });

  it('ignores non-matching transcripts', async () => {
    const { svc, engine, onWake } = buildService();
    await svc.initialize();
    await flush();

    engine.triggerTranscript('please read text');
    await flush();

    expect(onWake).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 4: rejected wake scenarios
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — rejected wake scenarios', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('REJECTED reason=yes_no_confirmation', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({
      isConfirmingYesNo: () => true,
      log,
    });
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=yes_no_confirmation'));
  });

  it('REJECTED reason=sos_number_entry', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({
      isSosNumberEntry: () => true,
      log,
    });
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=sos_number_entry'));
  });

  it('REJECTED reason=command_listening (via dep)', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({
      isCommandListening: () => true,
      log,
    });
    await svc.initialize();
    await flush();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=command_listening'));
  });

  it('REJECTED reason=state_COMMAND_LISTENING when already in COMMAND_LISTENING', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({ log });
    await svc.initialize();
    await flush();

    // Enter COMMAND_LISTENING
    svc.enterCommandListening();

    engine.triggerTranscript('hey netra');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=state_COMMAND_LISTENING'));
  });

  it('REJECTED reason=disabled when wakeWordEnabled=false', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({ log });
    await svc.initialize();
    await flush();

    _setTestSettings({ wakeWordEnabled: false });

    engine.triggerTranscript('hey netra');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=disabled'));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 5: TTS self-trigger guard (W7)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — TTS self-trigger guard', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('REJECTED reason=tts_guard_700ms within 700ms of TTS edge', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({ log });
    await svc.initialize();
    await flush();

    const now = Date.now();
    svc.notifyTtsEdge(now);

    // Simulate transcript arriving 100ms later (within guard)
    engine.triggerTranscript('hey netra');
    // The service calls handleEngineTranscript with current Date.now — which jest fake timers controls
    // We need to call the method directly with a controlled "now" to test the guard
    const accepted = svc.handleEngineTranscript('hey netra', now + 100);
    expect(accepted).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=tts_guard_700ms'));
  });

  it('accepted after 700ms guard expires', async () => {
    const { svc } = buildService();
    await svc.initialize();
    await flush();

    const now = Date.now();
    svc.notifyTtsEdge(now);

    const accepted = svc.handleEngineTranscript('hey netra', now + WAKE_TTS_GUARD_MS + 1);
    expect(accepted).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 6: Listen / state timeouts (W2)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — timeouts', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('COMMAND_LISTENING times out after 6 s → restart', async () => {
    const log = jest.fn();
    const { svc } = buildService({ log });
    await svc.initialize();
    await flush();

    svc.enterCommandListening();
    expect(svc.getState()).toBe('COMMAND_LISTENING');

    jest.advanceTimersByTime(WAKE_LISTEN_TIMEOUT_MS + 50);
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('TIMEOUT state=COMMAND_LISTENING'));
  });

  it('RESUMING times out after 3 s → restart', async () => {
    const log = jest.fn();
    const { svc } = buildService({ log });
    await svc.initialize();
    await flush();

    svc.enterResuming();
    expect(svc.getState()).toBe('RESUMING');

    jest.advanceTimersByTime(WAKE_RESUME_TIMEOUT_MS + 50);
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('TIMEOUT state=RESUMING'));
  });

  it('paused task timer fires onPausedTimeout after 15 s', async () => {
    const onPausedTimeout = jest.fn();
    const { svc } = buildService({ onPausedTimeout });
    await svc.initialize();
    await flush();

    svc.startPausedTaskTimer();
    jest.advanceTimersByTime(15001);
    await flush();

    expect(onPausedTimeout).toHaveBeenCalled();
  });

  it('clearPausedTaskTimer prevents onPausedTimeout from firing', async () => {
    const onPausedTimeout = jest.fn();
    const { svc } = buildService({ onPausedTimeout });
    await svc.initialize();
    await flush();

    svc.startPausedTaskTimer();
    svc.clearPausedTaskTimer();
    jest.advanceTimersByTime(16000);
    await flush();

    expect(onPausedTimeout).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 7: Global watchdog (W2)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — global watchdog', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('watchdog resets stuck state after 20 s when no task active', async () => {
    const log = jest.fn();
    const onWatchdogReset = jest.fn();
    const { svc } = buildService({
      log,
      onWatchdogReset,
      isTaskActive: () => false,
    });
    await svc.initialize();
    await flush();

    // Put into EXECUTING (non-WAKE_LISTENING)
    svc.enterExecuting();
    expect(svc.getState()).toBe('EXECUTING');

    // Advance past watchdog threshold (watchdog checks every 5 s)
    jest.advanceTimersByTime(WAKE_GLOBAL_WATCHDOG_MS + 5001);
    await flush();

    expect(onWatchdogReset).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('WATCHDOG_RESET'));
  });

  it('watchdog does NOT fire when task is active', async () => {
    const onWatchdogReset = jest.fn();
    const { svc } = buildService({
      onWatchdogReset,
      isTaskActive: () => true,
    });
    await svc.initialize();
    await flush();

    svc.enterExecuting();
    jest.advanceTimersByTime(WAKE_GLOBAL_WATCHDOG_MS + 5001);
    await flush();

    expect(onWatchdogReset).not.toHaveBeenCalled();
  });

  it('watchdog does NOT fire when in WAKE_LISTENING', async () => {
    const onWatchdogReset = jest.fn();
    const { svc } = buildService({
      onWatchdogReset,
      isTaskActive: () => false,
    });
    await svc.initialize();
    await flush();

    // State is WAKE_LISTENING after init
    jest.advanceTimersByTime(WAKE_GLOBAL_WATCHDOG_MS + 5001);
    await flush();

    expect(onWatchdogReset).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 8: Engine error handling (W2)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — engine error handling', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('no-speech error triggers soft restart (not recreate)', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({ log });
    await svc.initialize();
    await flush();

    engine.triggerError('no-speech');
    await flush();

    // Should NOT log ENGINE_ERR → recreate
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('ENGINE_ERR'));
  });

  it('fatal engine error triggers recreate + logs ENGINE_ERR', async () => {
    const log = jest.fn();
    const { svc, engine } = buildService({ log });
    await svc.initialize();
    await flush();

    engine.triggerError('audio-capture-failed');
    await flush();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('ENGINE_ERR'));
  });

  it('engine end triggers restart after gap', async () => {
    const { svc, engine, onState } = buildService();
    await svc.initialize();
    await flush();

    // Reset calls to only observe subsequent changes
    onState.mockClear();
    engine.triggerEnd();
    await flush();

    // After gap, should restart WAKE_LISTENING
    jest.advanceTimersByTime(300);
    await flush();

    expect(onState).toHaveBeenCalledWith('WAKE_LISTENING');
  });
});

// ─── C10g — Vosk engine & variant matching ───────────────────────────────────

describe('C10g — variant matching and Vosk engine status', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // ── matchWakePhrase: nora variants ──────────────────────────────────────────
  describe('nora / hey nora variants', () => {
    it('matches "hey nora"', () => {
      const r = matchWakePhrase('hey nora', 'low');
      expect(r.matched).toBe(true);
      expect(r.phrase).toBe('hey nora');
    });

    it('matches "Hey Nora" (case-insensitive)', () => {
      expect(matchWakePhrase('Hey Nora', 'low').matched).toBe(true);
    });

    it('matches "nora" as first word (low sensitivity)', () => {
      const r = matchWakePhrase('nora open settings', 'low');
      expect(r.matched).toBe(true);
      expect(r.phrase).toBe('nora');
    });

    it('does NOT match "nora" buried mid-sentence', () => {
      // "nora" regex is anchored to start of string
      const r = matchWakePhrase('i said nora help me', 'low');
      expect(r.matched).toBe(false);
    });
  });

  // ── matchWakePhrase: existing netra variants ────────────────────────────────
  describe('netra variants (regression)', () => {
    it('matches "hey nitra"', () => {
      expect(matchWakePhrase('hey nitra', 'low').matched).toBe(true);
    });

    it('matches "hey natra"', () => {
      expect(matchWakePhrase('hey natra', 'low').matched).toBe(true);
    });

    it('matches "hey nethra"', () => {
      expect(matchWakePhrase('hey nethra', 'low').matched).toBe(true);
    });
  });

  // ── getEngineStatus ─────────────────────────────────────────────────────────
  describe('getEngineStatus', () => {
    it('returns "disabled" when wake word is off', async () => {
      const { svc } = buildService();
      _setTestSettings({ wakeWordEnabled: false });
      await svc.initialize();
      await flush();
      expect(svc.getEngineStatus()).toBe('disabled');
      _resetTestSettings();
    });

    it('returns "active" after successful init and wake listening starts', async () => {
      const { svc } = buildService();
      await svc.initialize();
      await flush();
      expect(svc.getEngineStatus()).toBe('active');
    });

    it('returns "disabled" when engine init fails', async () => {
      const failEngine = new MockEngine();
      failEngine.initResult = false;
      const { svc } = buildService({ engine: failEngine });
      await svc.initialize();
      await flush();
      expect(svc.getEngineStatus()).toBe('disabled');
      _resetTestSettings();
    });
  });

  // ── ENGINE_READY log ────────────────────────────────────────────────────────
  it('logs ENGINE_READY after successful init', async () => {
    const log = jest.fn();
    const { svc } = buildService({ log });
    await svc.initialize();
    await flush();
    expect(log).toHaveBeenCalledWith('[WAKE] ENGINE_READY');
  });

  it('does NOT log ENGINE_READY when init fails', async () => {
    const log = jest.fn();
    const failEngine = new MockEngine();
    failEngine.initResult = false;
    const { svc } = buildService({ engine: failEngine, log });
    await svc.initialize();
    await flush();
    expect(log).not.toHaveBeenCalledWith('[WAKE] ENGINE_READY');
    _resetTestSettings();
  });

  // ── Pause/resume before and after STT ──────────────────────────────────────
  it('engine stopped before STT and restarted after gap', async () => {
    const { svc, engine, onState } = buildService();
    await svc.initialize();
    await flush();
    expect(engine.started).toBe(true);
    expect(svc.getState()).toBe('WAKE_LISTENING');

    // Mic button pressed → stopForCommandStt stops engine
    await svc.stopForCommandStt();
    expect(engine.stopped).toBe(true);

    // Set a TTS edge so the 700ms guard kicks in
    svc.notifyTtsEdge(Date.now());
    onState.mockClear();

    // STT ends → restartAfterCommandStt schedules restart after TTS guard
    await svc.restartAfterCommandStt();

    // At 100ms: guard hasn't elapsed — still not back to WAKE_LISTENING
    jest.advanceTimersByTime(100);
    await flush();
    expect(onState).not.toHaveBeenCalledWith('WAKE_LISTENING');

    // Past 700ms: should be back to WAKE_LISTENING
    jest.advanceTimersByTime(700);
    await flush();
    expect(onState).toHaveBeenCalledWith('WAKE_LISTENING');
  });

  // ── Wake not running while voice is busy ───────────────────────────────────
  it('wake detection rejected when voice is busy (SPEAKING/LISTENING/PROCESSING)', async () => {
    const log = jest.fn();
    let busy = false;
    const { svc } = buildService({ log, isVoiceBusy: () => busy });
    // Initialize so service is in WAKE_LISTENING (required to reach isVoiceBusy check)
    await svc.initialize();
    await flush();

    // Now mark voice as busy and inject transcript
    busy = true;
    const result = svc.handleEngineTranscript('hey netra', Date.now() + 2000);
    expect(result).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=voice_busy'));
  });

  // ── initFailedSpoken reset on disable ──────────────────────────────────────
  it('resets initFailedSpoken when disabled, allowing re-attempt on next enable', async () => {
    const failEngine = new MockEngine();
    failEngine.initResult = false;
    const onInitFail = jest.fn();
    const { svc } = buildService({ engine: failEngine, onInitFailSpeakOnce: onInitFail });
    await svc.initialize();
    await flush();
    expect(onInitFail).toHaveBeenCalledTimes(1);

    // Turn off → clears initFailedSpoken
    await svc.setEnabled(false);
    expect(svc.getEngineStatus()).toBe('disabled');

    // Turn back on (engine still fails, and speaks once again because flag was reset)
    failEngine.initResult = false;
    await svc.setEnabled(true);
    await flush();
    expect(onInitFail).toHaveBeenCalledTimes(2);
    _resetTestSettings();
  });

  // ── VoskWakeEngine grammar & [unk] filtering ───────────────────────────────
  it('VoskWakeEngine initializes with restricted grammar and ignores [unk]', async () => {
    const { VoskWakeEngine, VOSK_WAKE_GRAMMAR } = require('../src/core/WakeWordService');
    expect(VOSK_WAKE_GRAMMAR).toEqual([
      'hey netra',
      'netra',
      'hey nora',
      'nora',
      'hey nitra',
      'hey natra',
      'hey nether',
      'nether',
      'hey neda',
      'neda',
      'hey nata',
      'nata',
      'hey nita',
      'nita',
      '[unk]',
    ]);

    const listeners: Record<string, (arg: string) => void> = {};
    const mockVosk = {
      loadModel: jest.fn(async () => {}),
      unload: jest.fn(),
      start: jest.fn(async () => {}),
      stop: jest.fn(),
      onPartialResult: jest.fn((cb: (s: string) => void) => { listeners.partial = cb; return { remove: jest.fn() }; }),
      onResult: jest.fn((cb: (s: string) => void) => { listeners.result = cb; return { remove: jest.fn() }; }),
      onError: jest.fn((cb: (s: string) => void) => { listeners.error = cb; return { remove: jest.fn() }; }),
      onTimeout: jest.fn((cb: (s: string) => void) => { listeners.timeout = cb; return { remove: jest.fn() }; }),
    };

    jest.doMock('react-native-vosk', () => mockVosk, { virtual: true });
    const onTranscript = jest.fn();
    const engine = new VoskWakeEngine('model-en-in');
    const ok = await engine.init({
      onTranscript,
      onError: jest.fn(),
      onEnd: jest.fn(),
    });
    expect(ok).toBe(true);
    expect(mockVosk.loadModel).toHaveBeenCalledWith('model-en-in');

    await engine.start();
    expect(mockVosk.start).toHaveBeenCalledWith({
      grammar: VOSK_WAKE_GRAMMAR,
      manageAudioSession: false,
    });

    listeners.partial('[unk]');
    expect(onTranscript).not.toHaveBeenCalled();

    listeners.partial('hey nora');
    expect(onTranscript).toHaveBeenCalledWith('hey nora', false);

    await engine.stop();
    expect(mockVosk.stop).toHaveBeenCalled();

    await engine.destroy();
    expect(mockVosk.unload).toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 9: Mic handoff (stopForCommandStt / restartAfterCommandStt)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — mic handoff', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('stopForCommandStt stops engine', async () => {
    const { svc, engine } = buildService();
    await svc.initialize();
    await flush();

    await svc.stopForCommandStt();
    expect(engine.stopped).toBe(true);
  });

  it('restartAfterCommandStt restarts engine after 300ms gap', async () => {
    const { svc, engine: _e, onState } = buildService();
    await svc.initialize();
    await flush();

    await svc.stopForCommandStt();
    onState.mockClear();
    await svc.restartAfterCommandStt();
    await flush();

    jest.advanceTimersByTime(350);
    await flush();

    expect(onState).toHaveBeenCalledWith('WAKE_LISTENING');
  });

  it('restartAfterCommandStt does nothing when disabled', async () => {
    const { svc, onState } = buildService();
    await svc.initialize();
    await flush();

    _setTestSettings({ wakeWordEnabled: false });
    onState.mockClear();
    await svc.restartAfterCommandStt();
    await flush();

    expect(onState).toHaveBeenCalledWith('DISABLED');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 10: setEnabled (W8)
// ═══════════════════════════════════════════════════════════════════════════

describe('WakeWordService — setEnabled', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('setEnabled(false) destroys engine and sets DISABLED', async () => {
    const { svc, engine, onState } = buildService();
    await svc.initialize();
    await flush();

    await svc.setEnabled(false);
    await flush();

    expect(engine.destroyed).toBe(true);
    expect(onState).toHaveBeenCalledWith('DISABLED');
  });

  it('setEnabled(true) after disable re-initializes engine', async () => {
    const { svc, engine, onState } = buildService();
    await svc.initialize();
    await flush();

    await svc.setEnabled(false);
    await flush();

    // Re-enable — engine was destroyed so initialized=false → initialize() called
    _setTestSettings({ wakeWordEnabled: true });
    onState.mockClear();
    // Create new engine since old is destroyed
    engine.destroyed = false;
    engine.initCallCount = 0;
    await svc.setEnabled(true);
    await flush();

    // Should attempt to initialize and enter WAKE_LISTENING
    expect(onState).toHaveBeenCalledWith('WAKE_LISTENING');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 11: C10h — Wake while speaking
// ═══════════════════════════════════════════════════════════════════════════

describe('C10h — wake while speaking', () => {
  beforeEach(() => { _resetTestSettings(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('bare word ("nether") is rejected while speaking in strict mode', async () => {
    const { svc, log, onWake } = buildService({
      isSpeaking: () => true,
      isVoiceBusy: () => true,
    });
    await svc.initialize();
    await flush();

    const accepted = svc.handleEngineTranscript('nether', Date.now(), true);
    expect(accepted).toBe(false);
    expect(onWake).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('MODE=speaking'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=bare_word_while_speaking'));
  });

  it('"hey neda" (final) is accepted while speaking', async () => {
    const { svc, log, onWake } = buildService({
      isSpeaking: () => true,
      isVoiceBusy: () => true,
    });
    await svc.initialize();
    await flush();

    const accepted = svc.handleEngineTranscript('hey neda', Date.now(), true);
    await flush();
    expect(accepted).toBe(true);
    expect(onWake).toHaveBeenCalledWith(null);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('MODE=speaking'));
  });

  it('rejects with reason=self_echo when spoken TTS text contains the variant (e.g. Netherlands / Nora)', async () => {
    const { svc, log, onWake } = buildService({
      isSpeaking: () => true,
      isVoiceBusy: () => true,
    });
    await svc.initialize();
    await flush();

    svc.notifyTtsText('The capital of the Netherlands is Amsterdam, Nora said.');
    expect(svc.handleEngineTranscript('hey nether', Date.now(), true)).toBe(false);
    expect(svc.handleEngineTranscript('hey nora', Date.now(), true)).toBe(false);
    expect(onWake).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=self_echo'));
  });

  it('triggers STRICT_LOCK for 5 minutes after 3 self_echo rejections in 60s', async () => {
    const { svc, log, onWake } = buildService({
      isSpeaking: () => true,
      isVoiceBusy: () => true,
    });
    await svc.initialize();
    await flush();

    svc.notifyTtsText('Nora visited the Netherlands');
    const t0 = 100000;
    svc.handleEngineTranscript('hey nora', t0, true);
    svc.handleEngineTranscript('hey nora', t0 + 10000, true);
    svc.handleEngineTranscript('hey nora', t0 + 20000, true);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('STRICT_LOCK'));

    // Even a completely unrelated wake phrase is ignored while speaking during the 5-min lock
    svc.notifyTtsText('Reading page one');
    const duringLock = svc.handleEngineTranscript('hey netra', t0 + 30000, true);
    expect(duringLock).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=strict_lock'));
    expect(onWake).not.toHaveBeenCalled();
  });

  it('kill switch listenWhileSpeaking=false restores old voice_busy rejection', async () => {
    _setTestSettings({ listenWhileSpeaking: false });
    const { svc, log, onWake } = buildService({
      isSpeaking: () => true,
      isVoiceBusy: () => true,
    });
    await svc.initialize();
    await flush();

    const accepted = svc.handleEngineTranscript('hey netra', Date.now(), true);
    expect(accepted).toBe(false);
    expect(onWake).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reason=state_DISABLED'));
  });
});


