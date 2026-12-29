import type { AppStateStatus } from 'react-native';
import { getAppSettings, setWakeWordEnabled, WakeSensitivity } from './AppSettings';

function getReactNativeApis(): {
  AppState?: { addEventListener?: (t: string, cb: (s: AppStateStatus) => void) => { remove?: () => void } };
  Vibration?: { vibrate?: (ms: number) => void };
} {
  try {
    return require('react-native') as {
      AppState?: { addEventListener?: (t: string, cb: (s: AppStateStatus) => void) => { remove?: () => void } };
      Vibration?: { vibrate?: (ms: number) => void };
    };
  } catch {
    return {};
  }
}

export type WakeState =
  | 'DISABLED'
  | 'WAKE_LISTENING'
  | 'WAKE_DETECTED'
  | 'COMMAND_LISTENING'
  | 'EXECUTING'
  | 'RESUMING';

export const WAKE_LISTEN_TIMEOUT_MS = 6000;
export const WAKE_RESUME_TIMEOUT_MS = 3000;
export const WAKE_PAUSED_MAX_MS = 15000;
export const WAKE_GLOBAL_WATCHDOG_MS = 20000;
export const WAKE_RESTART_GAP_MS = 300;
export const WAKE_TTS_GUARD_MS = 700;
export const WAKE_VIBRATE_MS = 60;

export interface WakeMatchResult {
  matched: boolean;
  phrase: string | null;
  inlineCommand: string | null;
}

const CORE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'hey netra', regex: /\bhey\s+netra+\b/i },
  { label: 'hey nethra', regex: /\bhey\s+nethra+\b/i },
  { label: 'hey natra', regex: /\bhey\s+natra+\b/i },
  { label: 'hey nitra', regex: /\bhey\s+nitra+\b/i },
  { label: 'hey nora', regex: /\bhey\s+nora+\b/i },
  { label: 'hey nether', regex: /\bhey\s+nether\b/i },
  { label: 'hey neda', regex: /\bhey\s+neda+\b/i },
  { label: 'hey nata', regex: /\bhey\s+nata+\b/i },
  { label: 'hey nita', regex: /\bhey\s+nita+\b/i },
  { label: 'netra', regex: /^\s*netra+\b/i },
  { label: 'nora', regex: /^\s*nora+\b/i },
  { label: 'nether', regex: /^\s*nether\b/i },
  { label: 'neda', regex: /^\s*neda+\b/i },
  { label: 'nata', regex: /^\s*nata+\b/i },
  { label: 'nita', regex: /^\s*nita+\b/i },
];

const MEDIUM_EXTRA_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'he netra', regex: /\bhe\s+netra+\b/i },
  { label: 'hey nedra', regex: /\bhey\s+nedra+\b/i },
];

const HIGH_EXTRA_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'a netra', regex: /\ba\s+netra+\b/i },
  { label: 'hey net ra', regex: /\bhey\s+net\s+ra\b/i },
];

/**
 * Match wake phrase according to configured sensitivity.
 * Accepts: "hey netra", "netra" (first word), "hey nethra", "hey natra", "hey nitra".
 * Also extracts any inline command spoken in the same utterance.
 */
export function matchWakePhrase(
  transcript: string,
  sensitivity: WakeSensitivity = 'medium'
): WakeMatchResult {
  const cleaned = transcript.trim();
  if (!cleaned) return { matched: false, phrase: null, inlineCommand: null };

  const patterns =
    sensitivity === 'low'
      ? CORE_PATTERNS
      : sensitivity === 'high'
        ? [...CORE_PATTERNS, ...MEDIUM_EXTRA_PATTERNS, ...HIGH_EXTRA_PATTERNS]
        : [...CORE_PATTERNS, ...MEDIUM_EXTRA_PATTERNS];

  for (const { label, regex } of patterns) {
    const m = regex.exec(cleaned);
    if (m) {
      const after = cleaned
        .slice(m.index + m[0].length)
        .replace(/^[,.\s!?-]+/, '')
        .trim();
      return {
        matched: true,
        phrase: label,
        inlineCommand: after.length > 0 ? after : null,
      };
    }
  }
  return { matched: false, phrase: null, inlineCommand: null };
}

export interface WakeEngineCallbacks {
  onTranscript: (transcript: string, isFinal: boolean) => void;
  onError: (detail: string) => void;
  onEnd: () => void;
}

export interface WakeWordEngine {
  readonly id: string;
  init(callbacks: WakeEngineCallbacks): Promise<boolean>;
  start(): Promise<void>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}

export type WakeEngineStatus = 'active' | 'disabled';

export const VOSK_WAKE_GRAMMAR: string[] = [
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
];

/**
 * Offline Vosk wake-word adapter using react-native-vosk with a restricted grammar.
 * Runs locally on-device with no account or API key.
 */
export class VoskWakeEngine implements WakeWordEngine {
  public readonly id = 'vosk';
  private modelName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private vosk: any = null;
  private subs: Array<{ remove?: () => void }> = [];
  private callbacks: WakeEngineCallbacks | null = null;
  private started = false;

  constructor(modelName: string = 'model-en-in') {
    this.modelName = modelName;
  }

  public async init(callbacks: WakeEngineCallbacks): Promise<boolean> {
    this.callbacks = callbacks;
    try {
      const voskMod = require('react-native-vosk') as {
        loadModel: (path: string) => Promise<void>;
        unload: () => void;
        start: (options?: { grammar?: string[]; timeout?: number; manageAudioSession?: boolean }) => Promise<void>;
        stop: () => void;
        onResult: (cb: (e: string) => void) => { remove?: () => void };
        onPartialResult: (cb: (e: string) => void) => { remove?: () => void };
        onError: (cb: (e: string) => void) => { remove?: () => void };
        onTimeout: (cb: () => void) => { remove?: () => void };
      };
      this.vosk = voskMod;
      await voskMod.loadModel(this.modelName);

      this.clearSubs();
      const emitIfValid = (raw: string, isFinal: boolean): void => {
        const cleaned = (raw ?? '').trim().toLowerCase();
        if (!cleaned || cleaned === '[unk]') return;
        this.callbacks?.onTranscript(cleaned, isFinal);
      };

      this.subs.push(
        voskMod.onPartialResult((res: string) => emitIfValid(res, false)),
        voskMod.onResult((res: string) => emitIfValid(res, true)),
        voskMod.onError((err: string) => {
          this.started = false;
          this.callbacks?.onError(String(err ?? 'vosk_error'));
        }),
        voskMod.onTimeout(() => {
          this.started = false;
          this.callbacks?.onEnd();
        }),
      );
      return true;
    } catch {
      this.vosk = null;
      return false;
    }
  }

  public async start(): Promise<void> {
    if (!this.vosk || this.started) return;
    this.started = true;
    try {
      await this.vosk.start({
        grammar: VOSK_WAKE_GRAMMAR,
        manageAudioSession: false,
      });
    } catch (e) {
      this.started = false;
      throw e;
    }
  }

  public async stop(): Promise<void> {
    if (!this.vosk) return;
    this.started = false;
    try {
      this.vosk.stop();
    } catch {
      // ignore stop errors when already stopped
    }
  }

  public async destroy(): Promise<void> {
    this.clearSubs();
    this.started = false;
    if (this.vosk) {
      try {
        this.vosk.unload();
      } catch {
        // ignore unload errors
      }
      this.vosk = null;
    }
  }

  private clearSubs(): void {
    for (const sub of this.subs) {
      sub?.remove?.();
    }
    this.subs = [];
  }
}

export interface WakeServiceDeps {
  engine?: WakeWordEngine;
  onWakeDetected: (inlineCommand: string | null) => Promise<void> | void;
  onInitFailSpeakOnce: (message: string) => void;
  onStateChange?: (state: WakeState) => void;
  onWatchdogReset?: () => void;
  onPausedTimeout?: () => void;
  isConfirmingYesNo?: () => boolean;
  isSosNumberEntry?: () => boolean;
  isCommandListening?: () => boolean;
  isVoiceBusy?: () => boolean;
  isSpeaking?: () => boolean;
  isTaskActive?: () => boolean;
  isTakingPhoto?: () => boolean;
  vibrate?: (ms: number) => void;
  log?: (msg: string) => void;
}

/**
 * WakeWordService: single wake-word coordinator owned by VoiceController.
 * Enforces one-mic-owner handoff, 700ms TTS self-trigger guard, timeouts, and global watchdog.
 */
export class WakeWordService {
  private state: WakeState = 'DISABLED';
  private engine: WakeWordEngine;
  private deps: WakeServiceDeps;
  private initialized = false;
  private initFailedSpoken = false;
  private lastTtsEdgeAt = 0;
  private lastStateChangeAt = Date.now();
  private appInForeground = true;
  private hasAudioFocus = true;
  private inPhoneCall = false;

  private restartTimer: NodeJS.Timeout | null = null;
  private stateTimer: NodeJS.Timeout | null = null;
  private pausedTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private appStateSub: { remove?: () => void } | null = null;
  private destroyed = false;

  // C10h: strict mode while speaking + self-echo filter
  private lastPartialTranscript = '';
  private stablePartialCount = 0;
  private currentTtsChunk = '';
  private prevTtsChunk = '';
  private selfEchoTimestamps: number[] = [];
  private strictLockUntil = 0;

  constructor(deps: WakeServiceDeps) {
    this.deps = deps;
    this.engine = deps.engine ?? new VoskWakeEngine();
  }

  public getState(): WakeState {
    return this.state;
  }

  public isEnabled(): boolean {
    return getAppSettings().wakeWordEnabled && this.state !== 'DISABLED';
  }

  /**
   * Returns the display status for the Hey Netra settings row:
   * 'active'   – engine is running and listening
   * 'disabled' – toggle is off or engine stopped
   */
  public getEngineStatus(): WakeEngineStatus {
    if (!getAppSettings().wakeWordEnabled) return 'disabled';
    if (this.state === 'WAKE_LISTENING') return 'active';
    return 'disabled';
  }

  private log(msg: string): void {
    const formatted = `[WAKE] ${msg}`;
    console.log(formatted);
    this.deps.log?.(formatted);
  }

  public async initialize(): Promise<boolean> {
    if (this.destroyed) return false;
    const settings = getAppSettings();
    if (!settings.wakeWordEnabled) {
      this.setState('DISABLED');
      return false;
    }

    const ok = await this.engine.init({
      onTranscript: (t, isFinal) => this.handleEngineTranscript(t, Date.now(), isFinal),
      onError: (detail) => this.handleEngineError(detail),
      onEnd: () => this.handleEngineEnd(),
    });

    if (!ok) {
      this.log(`INIT_FAIL engine=${this.engine.id}`);
      this.setState('DISABLED');
      try {
        if (typeof setWakeWordEnabled === 'function') {
          setWakeWordEnabled(false);
        }
      } catch {
        // ignore in test mocks
      }
      if (!this.initFailedSpoken) {
        this.initFailedSpoken = true;
        this.deps.onInitFailSpeakOnce('Voice wake-up is not available right now.');
      }
      return false;
    }

    this.initialized = true;
    this.bindAppState();
    this.startGlobalWatchdog();
    await this.startWakeListening();
    this.log('ENGINE_READY');
    return true;
  }

  private bindAppState(): void {
    if (this.appStateSub) return;
    try {
      const { AppState } = getReactNativeApis();
      if (AppState?.addEventListener) {
        this.appStateSub = AppState.addEventListener('change', (next: AppStateStatus) => {
          void this.handleAppStateChange(next);
        });
      }
    } catch {
      // Jest fallback when AppState.addEventListener is unavailable
    }
  }

  public async handleAppStateChange(next: AppStateStatus): Promise<void> {
    if (next === 'active') {
      this.appInForeground = true;
      if (getAppSettings().wakeWordEnabled && this.hasAudioFocus && !this.inPhoneCall) {
        if (!this.initialized) {
          await this.initialize();
        } else if (this.state === 'DISABLED' || this.state === 'WAKE_LISTENING') {
          await this.startWakeListening();
        }
      }
    } else {
      this.appInForeground = false;
      await this.engine.stop();
      this.clearRestartTimer();
    }
  }

  public async handleAudioFocusChange(hasFocus: boolean): Promise<void> {
    this.hasAudioFocus = hasFocus;
    if (!hasFocus) {
      await this.engine.stop();
      this.clearRestartTimer();
    } else if (this.appInForeground && !this.inPhoneCall && getAppSettings().wakeWordEnabled) {
      await this.restartAfterGap();
    }
  }

  public async handlePhoneCallState(inCall: boolean): Promise<void> {
    this.inPhoneCall = inCall;
    if (inCall) {
      await this.engine.stop();
      this.clearRestartTimer();
    } else if (this.appInForeground && this.hasAudioFocus && getAppSettings().wakeWordEnabled) {
      await this.restartAfterGap();
    }
  }

  public async setEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      this.clearAllTimers();
      this.initialized = false;
      this.initFailedSpoken = false; // allow re-attempt on next enable
      await this.engine.destroy();
      this.setState('DISABLED');
      return;
    }
    if (!this.initialized) {
      await this.initialize();
    } else {
      await this.startWakeListening();
    }
  }

  /**
   * Mark TTS start or finish edge for 700 ms self-trigger guard (W7).
   */
  public notifyTtsEdge(now: number = Date.now()): void {
    this.lastTtsEdgeAt = now;
  }

  /**
   * Record spoken TTS text for self-echo filtering (keeps current + previous chunk).
   */
  public notifyTtsText(text: string): void {
    this.prevTtsChunk = this.currentTtsChunk;
    this.currentTtsChunk = text;
  }

  private isTtsSpeakingNow(): boolean {
    return Boolean(this.deps.isSpeaking?.());
  }

  private isBlockedForListening(): boolean {
    if (getAppSettings().listenWhileSpeaking && this.isTtsSpeakingNow()) {
      return Boolean(this.deps.isCommandListening?.());
    }
    return Boolean(this.deps.isVoiceBusy?.());
  }

  /**
   * Stop wake engine before command STT starts (one mic owner, W2).
   */
  public async stopForCommandStt(): Promise<void> {
    this.clearRestartTimer();
    await this.engine.stop();
    console.log(`[WAKE] PAUSED enabled=${getAppSettings().wakeWordEnabled}`);
  }

  /**
   * Stop wake engine while TTS is speaking so it never feeds on Netra's own speech (C10c).
   */
  public async stopForTts(): Promise<void> {
    this.clearRestartTimer();
    await this.engine.stop();
  }

  /**
   * Restart wake engine after command STT & execution/resume finish (300ms gap, or 700ms after TTS edge).
   */
  public async restartAfterCommandStt(): Promise<void> {
    if (this.destroyed || !getAppSettings().wakeWordEnabled) {
      this.setState('DISABLED');
      return;
    }
    if (this.isBlockedForListening()) {
      return;
    }
    this.clearStateTimer();
    this.clearPausedTimer();
    await this.restartAfterGap();
    console.log('[WAKE] RESUMED');
  }

  public enterCommandListening(): void {
    this.setState('COMMAND_LISTENING');
    this.clearStateTimer();
    this.stateTimer = setTimeout(() => {
      if (this.state === 'COMMAND_LISTENING') {
        this.log('TIMEOUT state=COMMAND_LISTENING ms=6000');
        void this.restartAfterCommandStt();
      }
    }, WAKE_LISTEN_TIMEOUT_MS);
  }

  public enterExecuting(): void {
    this.setState('EXECUTING');
    this.clearStateTimer();
  }

  public enterResuming(): void {
    this.setState('RESUMING');
    this.clearStateTimer();
    this.stateTimer = setTimeout(() => {
      if (this.state === 'RESUMING') {
        this.log('TIMEOUT state=RESUMING ms=3000');
        void this.restartAfterCommandStt();
      }
    }, WAKE_RESUME_TIMEOUT_MS);
  }

  public startPausedTaskTimer(): void {
    this.clearPausedTimer();
    this.pausedTimer = setTimeout(() => {
      this.log('TIMEOUT state=PAUSED_TASK ms=15000');
      this.deps.onPausedTimeout?.();
      void this.restartAfterCommandStt();
    }, WAKE_PAUSED_MAX_MS);
  }

  public clearPausedTaskTimer(): void {
    this.clearPausedTimer();
  }

  private normalizeForEcho(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private isSelfEcho(matchedPhrase: string): boolean {
    const haystack = this.normalizeForEcho(`${this.prevTtsChunk} ${this.currentTtsChunk}`);
    if (!haystack) return false;
    const normPhrase = this.normalizeForEcho(matchedPhrase);
    if (normPhrase && haystack.includes(normPhrase)) return true;
    const variantToken = normPhrase.replace(/^hey\s+/, '').trim();
    if (variantToken.length >= 3 && haystack.includes(variantToken)) {
      return true;
    }
    return false;
  }

  /**
   * Process transcript from the wake engine (or injected in tests).
   */
  public handleEngineTranscript(
    transcript: string,
    now: number = Date.now(),
    isFinal: boolean = true
  ): boolean {
    const isSpeakingStrict = this.isTtsSpeakingNow() && getAppSettings().listenWhileSpeaking;
    const modeLabel = isSpeakingStrict ? 'speaking' : 'idle';

    if (isSpeakingStrict) {
      if (now < this.strictLockUntil) {
        this.log(`MODE=${modeLabel}`);
        this.log(`REJECTED heard="${transcript.trim()}" reason=strict_lock`);
        return false;
      }
      if (!isFinal) {
        const norm = transcript.trim().toLowerCase();
        if (norm && norm === this.lastPartialTranscript) {
          this.stablePartialCount++;
        } else {
          this.lastPartialTranscript = norm;
          this.stablePartialCount = norm ? 1 : 0;
        }
        if (this.stablePartialCount < 2) {
          return false;
        }
      } else {
        this.lastPartialTranscript = '';
        this.stablePartialCount = 0;
      }
    } else if (isFinal) {
      this.lastPartialTranscript = '';
      this.stablePartialCount = 0;
    }

    const sensitivity = getAppSettings().wakeWordSensitivity;
    const match = matchWakePhrase(transcript, sensitivity);
    if (!match.matched) {
      if (transcript.trim()) {
        this.log(`REJECTED heard="${transcript.trim()}" reason=no_wake_phrase`);
      }
      return false;
    }

    this.log(`MODE=${modeLabel}`);

    if (isSpeakingStrict) {
      if (!match.phrase || !/^hey\s+/i.test(match.phrase)) {
        this.log(`REJECTED heard="${transcript.trim()}" reason=bare_word_while_speaking`);
        return false;
      }
      if (this.isSelfEcho(match.phrase)) {
        this.log(`REJECTED heard="${transcript.trim()}" reason=self_echo`);
        this.selfEchoTimestamps.push(now);
        this.selfEchoTimestamps = this.selfEchoTimestamps.filter((t) => now - t <= 60_000);
        if (this.selfEchoTimestamps.length >= 3) {
          this.strictLockUntil = now + 5 * 60_000;
          this.selfEchoTimestamps = [];
          this.log('STRICT_LOCK duration=5m reason=3_self_echoes_in_60s');
        }
        return false;
      }
    }

    if (!getAppSettings().wakeWordEnabled) {
      this.log(`REJECTED heard="${transcript.trim()}" reason=disabled`);
      return false;
    }
    if (this.state !== 'WAKE_LISTENING') {
      this.log(`REJECTED heard="${transcript.trim()}" reason=state_${this.state}`);
      return false;
    }
    if (this.deps.isCommandListening?.()) {
      this.log(`REJECTED heard="${transcript.trim()}" reason=command_listening`);
      return false;
    }
    if (this.deps.isConfirmingYesNo?.()) {
      this.log(`REJECTED heard="${transcript.trim()}" reason=yes_no_confirmation`);
      return false;
    }
    if (this.deps.isSosNumberEntry?.()) {
      this.log(`REJECTED heard="${transcript.trim()}" reason=sos_number_entry`);
      return false;
    }
    if (this.isBlockedForListening()) {
      this.log(`REJECTED heard="${transcript.trim()}" reason=voice_busy`);
      return false;
    }
    if (!isSpeakingStrict && now - this.lastTtsEdgeAt < WAKE_TTS_GUARD_MS) {
      this.log(
        `REJECTED heard="${transcript.trim()}" reason=tts_guard_700ms delta=${now - this.lastTtsEdgeAt}`
      );
      return false;
    }

    // Wake accepted!
    this.lastPartialTranscript = '';
    this.stablePartialCount = 0;
    this.setState('WAKE_DETECTED');
    this.log(`MATCHED phrase="${match.phrase ?? 'netra'}"`);
    this.log(`DETECTED ms=0 inline=${match.inlineCommand ? 'yes' : 'no'}`);

    // Short vibration only (no beep, W4)
    if (getAppSettings().vibrationEnabled) {
      if (this.deps.vibrate) {
        this.deps.vibrate(WAKE_VIBRATE_MS);
      } else {
        getReactNativeApis().Vibration?.vibrate?.(WAKE_VIBRATE_MS);
      }
    }

    void this.dispatchWake(match.inlineCommand);
    return true;
  }

  private async dispatchWake(inlineCommand: string | null): Promise<void> {
    await this.stopForCommandStt();
    await this.deps.onWakeDetected(inlineCommand);
  }

  private handleEngineError(detail: string): void {
    if (this.state !== 'WAKE_LISTENING' || this.destroyed) return;
    if (this.isBlockedForListening()) return;
    if (/no-speech|aborted/i.test(detail)) {
      void this.restartAfterGap(150);
      return;
    }
    this.log(`ENGINE_ERR detail="${detail}" -> recreate`);
    void this.recreateAndRestart();
  }

  private handleEngineEnd(): void {
    if (this.state !== 'WAKE_LISTENING' || this.destroyed) return;
    if (this.isBlockedForListening()) return;
    if (!this.appInForeground || !this.hasAudioFocus || this.inPhoneCall) return;
    void this.restartAfterGap(150);
  }

  private async recreateAndRestart(): Promise<void> {
    this.clearRestartTimer();
    await this.engine.destroy();
    this.initialized = false;
    if (this.isBlockedForListening()) return;
    this.restartTimer = setTimeout(() => {
      if (!this.isBlockedForListening()) {
        void this.initialize();
      }
    }, WAKE_RESTART_GAP_MS);
  }

  private async restartAfterGap(gapMs: number = WAKE_RESTART_GAP_MS): Promise<void> {
    this.clearRestartTimer();
    if (this.isBlockedForListening()) return;
    const isSpeakingWithListen = getAppSettings().listenWhileSpeaking && this.isTtsSpeakingNow();
    const ttsRemainingMs =
      this.lastTtsEdgeAt > 0 && !isSpeakingWithListen
        ? Math.max(0, WAKE_TTS_GUARD_MS - (Date.now() - this.lastTtsEdgeAt))
        : 0;
    const effectiveGap = Math.max(gapMs, ttsRemainingMs);
    this.restartTimer = setTimeout(() => {
      void this.startWakeListening();
    }, effectiveGap);
  }

  private async startWakeListening(): Promise<void> {
    if (
      this.destroyed ||
      !getAppSettings().wakeWordEnabled ||
      !this.appInForeground ||
      !this.hasAudioFocus ||
      this.inPhoneCall ||
      this.isBlockedForListening()
    ) {
      return;
    }
    if (!this.initialized) return;
    const isSpeakingWithListen = getAppSettings().listenWhileSpeaking && this.isTtsSpeakingNow();
    if (!isSpeakingWithListen && this.lastTtsEdgeAt > 0 && Date.now() - this.lastTtsEdgeAt < WAKE_TTS_GUARD_MS) {
      await this.restartAfterGap(WAKE_TTS_GUARD_MS);
      return;
    }
    this.setState('WAKE_LISTENING');
    try {
      await this.engine.start();
    } catch {
      await this.recreateAndRestart();
    }
  }

  private startGlobalWatchdog(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = setInterval(() => {
      if (this.destroyed || !getAppSettings().wakeWordEnabled) return;
      if (this.state === 'WAKE_LISTENING' || this.state === 'DISABLED') return;
      if (this.deps.isTaskActive?.()) return;
      if (Date.now() - this.lastStateChangeAt >= WAKE_GLOBAL_WATCHDOG_MS) {
        this.log(`WATCHDOG_RESET from=${this.state} -> WAKE_LISTENING`);
        this.deps.onWatchdogReset?.();
        void this.restartAfterCommandStt();
      }
    }, 5000);
  }

  private setState(next: WakeState): void {
    if (this.state !== next) {
      this.lastStateChangeAt = Date.now();
    }
    this.state = next;
    this.deps.onStateChange?.(next);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private clearStateTimer(): void {
    if (this.stateTimer) {
      clearTimeout(this.stateTimer);
      this.stateTimer = null;
    }
  }

  private clearPausedTimer(): void {
    if (this.pausedTimer) {
      clearTimeout(this.pausedTimer);
      this.pausedTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearRestartTimer();
    this.clearStateTimer();
    this.clearPausedTimer();
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  public async destroy(): Promise<void> {
    this.destroyed = true;
    this.clearAllTimers();
    this.appStateSub?.remove?.();
    this.appStateSub = null;
    await this.engine.destroy();
    this.setState('DISABLED');
  }
}
