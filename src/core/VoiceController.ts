import {
  ExpoSpeechRecognitionErrorEvent,
  ExpoSpeechRecognitionModule,
  ExpoSpeechRecognitionResultEvent,
} from 'expo-speech-recognition';
import Tts from 'react-native-tts';
import { SpeechArbiter, PausedSpeechState } from './SpeechArbiter';
import { ModuleRegistry } from './ModuleRegistry';
import { Watchdog } from './watchdog';
import { ModulePauseToken, setReadCursor, SpeechMessage } from './FeatureModule';
import { cameraService } from './CameraService';
import { playBeepAndHaptic, playNavStartCue } from '../ui/feedback';
import {
  VoskWakeEngine,
  WakeState,
  WakeWordEngine,
  WakeWordService,
} from './WakeWordService';
import { parseSettingsVoiceCommand, getAppSettings } from './AppSettings';
import { matchIntent, shouldRouteToAskAi } from './intentMatcher';
import { getDateSpeech, getTimeSpeech } from '../modules/assistant/dateTime';
import { handleAskAi, handleWeather, initAskAiModule } from '../modules/assistant/AskAiModule';

export type VoiceState = 'IDLE' | 'LISTENING' | 'PROCESSING' | 'SPEAKING';

export interface VCEvent {
  id: number;
  timestamp: string;
  message: string;
}

export interface VoiceControllerListener {
  onStateChange: (state: VoiceState) => void;
  onTranscript?: (transcript: string) => void;
  onSpeech?: (text: string) => void;
  onDiagnosticError?: (detail: string) => void;
  onEventsChange?: (events: VCEvent[]) => void;
  onWakeStateChange?: (state: WakeState) => void;
}

interface PausedTaskContext {
  pausedSpeech: PausedSpeechState | null;
  pendingChunks: SpeechMessage[];
  currentChunkIndex: number;
  totalChunks: number;
  moduleToken: ModulePauseToken | null;
  moduleId: string | null;
}

export interface PendingNavQuestion {
  kind: 'confirm' | 'choice';
  onAnswer: (transcript: string) => void;
  onCancel?: () => void;
  timeoutTimer: NodeJS.Timeout | null;
}

const MAX_LISTEN_MS = 6000;
const POST_STOP_GRACE_MS = 1000;
const POST_BEEP_DELAY_MS = 300;
const AWAIT_TIMEOUT_MS = 3000;
const TTS_FALLBACK_BUFFER_MS = 2000;
const MAX_VC_EVENTS = 10;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout: ${label} (${ms}ms)`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatTimestamp(date: Date = new Date()): string {
  const pad = (n: number, w: number = 2) => String(n).padStart(w, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/**
 * VoiceController is the single owner of the mic, TTS, and voice state machine.
 * Architecture Rule: No other file may import expo-speech-recognition or react-native-tts.
 */
export class VoiceController {
  private state: VoiceState = 'IDLE';
  private arbiter: SpeechArbiter;
  private registry: ModuleRegistry;
  private watchdog: Watchdog;
  private listeners: Set<VoiceControllerListener> = new Set();

  private listenTimer: NodeJS.Timeout | null = null;
  private sttReadyTimer: NodeJS.Timeout | null = null;
  private sttRecoverTimer: NodeJS.Timeout | null = null;
  private sttPostRecoverTimer: NodeJS.Timeout | null = null;
  private sttRecoverAttempted = false;
  private recoveringStt = false;
  private ttsActiveUtterance = false;
  private activeUtteranceTimeoutMs = 10000;
  private postStopTimer: NodeJS.Timeout | null = null;
  private ttsFallbackTimer: NodeJS.Timeout | null = null;
  private ttsInitialized = false;
  private currentTtsLang = 'en-IN';
  private currentTtsRate = 0.5;
  private pendingChunks: SpeechMessage[] = [];
  private totalChunks = 0;
  private currentChunkIndex = 0;
  private speechCancelled = false;
  private isStartingListening = false;
  private lastMicTapAt = 0;
  private readingSessionId = 0;
  private recognitionAvailable = true;
  private lastPartialTranscript = '';
  private activeListenResolve: ((candidates: string[]) => void) | null = null;
  private ttsIdleWaiters: Array<() => void> = [];
  private events: VCEvent[] = [];
  private eventSeq = 0;

  private speechSubscriptions: Array<{ remove?: () => void }> = [];
  private ttsSubscriptions: Array<{ remove?: () => void }> = [];

  private wakeService: WakeWordService;
  private wakeListenActive = false;
  private wakeHazardRelistenPending = false;
  private wakeCommandActive = false;
  private pendingResumeAfterSpeech = false;
  private pausedContext: PausedTaskContext | null = null;
  private activeModuleId: string | null = null;
  private yesNoConfirming = false;
  private sosNumberEntry = false;
  private sosCountingDown = false;
  private obstacleOrNavActive = false;
  private wakeSettingHandler: ((transcript: string) => boolean) | null = null;

  private sttSessionId = 0;
  private activeSttSessionId = 0;
  private sttSessionStartedAt = 0;
  private sttRetryUsed = false;
  private failureSpokenThisTap = false;
  private recognizerPotentiallyActive = false;
  private releaseWaiterResolve: (() => void) | null = null;
  private currentListenOptions:
    | { fromWake?: boolean; maxMs?: number; wakeT0?: number }
    | undefined;
  private instantRetryTimer: NodeJS.Timeout | null = null;
  private partialStableTimer: NodeJS.Timeout | null = null;
  private lastTtsFinishSource: 'finish' | 'fallback' | 'error' | 'idle' = 'idle';
  private lastTtsFinishAt = 0;
  private suppressWakeRestart = false;
  private wakeResumeTimer: NodeJS.Timeout | null = null;
  private lastNavListenMeta: { elapsed: number; endReason: string } = {
    elapsed: 0,
    endReason: '',
  };
  private pendingNavQuestion: PendingNavQuestion | null = null;
  private pendingListenWaiter: ((transcript: string) => void) | null = null;

  constructor(registry: ModuleRegistry, wakeEngine?: WakeWordEngine) {
    this.registry = registry;

    this.watchdog = new Watchdog(() => {
      this.handleWatchdogTimeout();
    }, 10000);

    this.arbiter = new SpeechArbiter({
      onSpeak: (msg) => this.performSpeak(msg),
      onInterrupt: () => this.performStopSpeaking(),
    });

    this.wakeService = new WakeWordService({
      engine: wakeEngine ?? new VoskWakeEngine(),
      onWakeDetected: (inlineCmd) => this.handleWakeTriggered(inlineCmd),
      onInitFailSpeakOnce: (msg) => this.speakDirect(msg, 'HIGH'),
      onStateChange: (ws) => {
        for (const l of this.listeners) {
          l.onWakeStateChange?.(ws);
        }
      },
      onWatchdogReset: () => {
        this.wakeListenActive = false;
        this.wakeCommandActive = false;
      },
      onPausedTimeout: () => {
        this.resumePausedContext('paused_max_15s');
      },
      isConfirmingYesNo: () => this.yesNoConfirming,
      isSosNumberEntry: () => this.sosNumberEntry,
      isCommandListening: () => this.state === 'LISTENING',
      isVoiceBusy: () =>
        this.state !== 'IDLE' ||
        this.ttsActiveUtterance ||
        this.yesNoConfirming ||
        this.sosNumberEntry,
      isSpeaking: () => this.state === 'SPEAKING' || this.ttsActiveUtterance,
      isTaskActive: () =>
        this.state !== 'IDLE' || this.obstacleOrNavActive || this.sosCountingDown,
      isTakingPhoto: () =>
        this.registry.getAll().some((m) => m.isTakingPhoto?.() ?? false),
      log: (msg) => this.logEvent(msg),
    });

    this.checkStartupAvailability();
    this.bindSpeechListeners();
    this.bindTtsListeners();
    this.logEvent('INIT');
    void this.warmupTts();

    // Wire AskAiModule with this VC's listen/speak helpers (no API key in app)
    initAskAiModule({
      getInstallId: async () => {
        try {
          // expo-application may not be available in all test environments
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { Application } = require('expo-application') as any;
          return String(Application?.applicationId ?? 'unknown');
        } catch {
          return 'unknown';
        }
      },
      listenOnce: (maxMs: number) =>
        this.listenOnce(maxMs, true, { suppressWakeRestart: true, cueMode: 'none' }),
      speak: (text: string) =>
        new Promise<void>((resolve) => {
          this.speakDirect(text, 'HIGH');
          // Resolve after a generous TTS estimate so consent flow doesn't race
          setTimeout(resolve, text.length * 80 + 500);
        }),
    });
  }

  private async warmupTts(): Promise<void> {
    try {
      if (this.ttsInitialized) return;
      await withTimeout(Tts.getInitStatus(), AWAIT_TIMEOUT_MS, 'Tts.getInitStatus');
      await withTimeout(Tts.setDefaultLanguage('en-IN'), AWAIT_TIMEOUT_MS, 'Tts.setDefaultLanguage');
      this.currentTtsLang = 'en-IN';
      this.ttsInitialized = true;
      this.logEvent('TTS_WARMUP_OK');
    } catch {
      // Non-fatal: speakWithTts will retry initialization
    }
  }

  private resetWatchdog(reason: string, timeoutMs?: number): void {
    if (this.state === 'IDLE') return;
    const effectiveTimeout = timeoutMs ?? this.activeUtteranceTimeoutMs;
    this.activeUtteranceTimeoutMs = effectiveTimeout;
    this.watchdog.kick(effectiveTimeout);
    this.logEvent(`WATCHDOG_RESET reason=${reason} ms=${effectiveTimeout}`);
  }

  public getState(): VoiceState {
    return this.state;
  }

  public getWakeService(): WakeWordService {
    return this.wakeService;
  }

  public getWakeState(): WakeState {
    return this.wakeService.getState();
  }

  public async initWakeWord(): Promise<boolean> {
    return this.wakeService.initialize();
  }

  public setYesNoConfirming(active: boolean): void {
    this.yesNoConfirming = active;
  }

  public setSosNumberEntry(active: boolean): void {
    this.sosNumberEntry = active;
  }

  public setSosCountingDown(active: boolean): void {
    this.sosCountingDown = active;
  }

  public setObstacleOrNavActive(active: boolean): void {
    this.obstacleOrNavActive = active;
  }

  public setWakeSettingHandler(handler: ((transcript: string) => boolean) | null): void {
    this.wakeSettingHandler = handler;
  }

  public getPausedContext(): PausedTaskContext | null {
    return this.pausedContext;
  }

  public getEvents(): VCEvent[] {
    return [...this.events];
  }

  public subscribe(listener: VoiceControllerListener): () => void {
    this.listeners.add(listener);
    listener.onStateChange(this.state);
    listener.onEventsChange?.(this.getEvents());
    return () => this.listeners.delete(listener);
  }

  /**
   * Push-to-talk entry point wired to MicButton.
   * - IDLE -> beep + 300ms delay -> start listening
   * - LISTENING -> cancel listening -> IDLE
   * - SPEAKING -> stop TTS -> beep + 300ms delay -> start listening
   * - PROCESSING -> cancel back to IDLE
   */
  public async handleMicButtonPress(): Promise<void> {
    const now = Date.now();
    if (this.lastMicTapAt > 0 && now - this.lastMicTapAt < 500) {
      this.logEvent('TAP_MIC_IGNORED reason=debounce_500ms');
      return;
    }
    this.lastMicTapAt = now;

    if (this.isStartingListening) {
      this.logEvent('TAP_MIC_IGNORED reason=session_starting');
      return;
    }

    // If an obstacle scan is active, a mic tap stops the scan immediately instead of listening
    if (cameraService.isStreaming?.()) {
      this.logEvent(`TAP_MIC_STOP_SCAN state=${this.state}`);
      this.speechCancelled = true;
      this.readingSessionId++;
      this.clearListenTimers();
      this.pendingChunks = [];
      this.performStopSpeaking();
      this.arbiter.flush();
      cameraService.release('tap_stop');
      this.speechCancelled = false;
      this.arbiter.enqueue({
        text: 'Stopped.',
        priority: 'HIGH',
        timestamp: Date.now(),
      });
      return;
    }

    this.logEvent(`TAP_MIC state=${this.state}`);

    switch (this.state) {
      case 'IDLE':
        this.isStartingListening = true;
        this.sttRetryUsed = false;
        this.failureSpokenThisTap = false;
        try {
          await this.beepAndWait();
          const maxMs = this.pendingNavQuestion
            ? this.pendingNavQuestion.kind === 'choice'
              ? 10000
              : 8000
            : undefined;
          await this.startListening(maxMs ? { maxMs } : undefined);
        } finally {
          this.isStartingListening = false;
        }
        break;
      case 'LISTENING':
        await playBeepAndHaptic();
        await this.cancelListening();
        break;
      case 'SPEAKING':
        this.speechCancelled = true;
        this.readingSessionId++;
        if (this.activeModuleId === 'text' && this.pendingChunks.length > 0) {
          const pausedSpeech = this.arbiter.pause();
          const pausedChunks = [...this.pendingChunks];
          const pausedChunkIdx = this.currentChunkIndex;
          const pausedTotalChunks = this.totalChunks;
          const activeMod = this.registry.get('text');
          const moduleToken = activeMod?.pause?.() ?? null;
          this.pendingChunks = [];
          this.pausedContext = {
            pausedSpeech,
            pendingChunks: pausedChunks,
            currentChunkIndex: pausedChunkIdx,
            totalChunks: pausedTotalChunks,
            moduleToken,
            moduleId: 'text',
          };
          this.logEvent(`[VC] INTERRUPT task=text chunk=${pausedChunkIdx} reason=tap_during_speaking`);
        } else {
          if (this.pendingChunks.length > 0) {
            this.logEvent(`CHUNK_SKIP remaining=${this.pendingChunks.length} reason=tap_during_speaking`);
          }
          this.pendingChunks = [];
          this.arbiter.flush();
        }
        this.performStopSpeaking();
        this.logEvent('CALL cameraService.release()');
        cameraService.release();
        this.setState('IDLE');
        void playBeepAndHaptic();
        break;
      case 'PROCESSING':
        this.reset();
        break;
    }
  }

  private async beepAndWait(): Promise<void> {
    try {
      await withTimeout(playBeepAndHaptic(), 1000, 'playBeepAndHaptic');
    } catch {
      // ignore beep timeout
    }
    this.logEvent(`POST_BEEP_DELAY ${POST_BEEP_DELAY_MS}ms`);
    await new Promise<void>((resolve) => setTimeout(resolve, POST_BEEP_DELAY_MS));
  }

  private async releasePreviousRecognizer(): Promise<void> {
    const t0 = Date.now();
    this.activeSttSessionId = 0;
    if (!this.recognizerPotentiallyActive) {
      this.logEvent('[VC] MIC_RELEASED ms=0');
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.releaseWaiterResolve = null;
        this.recognizerPotentiallyActive = false;
        resolve();
      };
      const timer = setTimeout(done, 400);
      this.releaseWaiterResolve = done;
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        done();
      }
    });
    this.logEvent(`[VC] MIC_RELEASED ms=${Date.now() - t0}`);
  }

  private scheduleInstantRetry(): void {
    this.sttRetryUsed = true;
    if (this.instantRetryTimer) clearTimeout(this.instantRetryTimer);
    this.instantRetryTimer = setTimeout(() => {
      this.instantRetryTimer = null;
      if (this.state !== 'LISTENING') return;
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        // ignore
      }
      void this.startListening(this.currentListenOptions);
    }, 400);
  }

  private speakListenFailedOnce(): void {
    if (this.failureSpokenThisTap) return;
    this.failureSpokenThisTap = true;
    this.speakDirect("I didn't catch that", 'NORMAL');
  }

  /**
   * Check recognizer availability, request permissions via expo-speech-recognition,
   * and start recognition (lang en-IN, interimResults true, continuous false, max 6s).
   */
  public async startListening(options?: {
    fromWake?: boolean;
    maxMs?: number;
    wakeT0?: number;
  }): Promise<void> {
    await this.wakeService.stopForCommandStt();
    await this.releasePreviousRecognizer();
    if (this.state === 'SPEAKING') {
      this.performStopSpeaking();
    }
    this.speechCancelled = false;
    this.wakeListenActive = Boolean(options?.fromWake);
    this.currentListenOptions = options;

    const available = this.checkRecognitionAvailable();
    if (!available) {
      this.wakeListenActive = false;
      this.logEvent('RECOGNIZER_UNAVAILABLE');
      this.notifyDiagnosticError('Speech recognition is not available on this phone');
      this.speakDirect('Speech recognition is not available on this phone', 'HIGH');
      return;
    }

    const hasPermission = await this.ensureSpeechPermission();
    if (!hasPermission) {
      this.wakeListenActive = false;
      this.logEvent('PERMISSION_DENIED');
      this.notifyDiagnosticError('PERMISSION_DENIED: Microphone/Speech permission not granted');
      this.speakDirect('Microphone permission is needed', 'HIGH');
      return;
    }

    this.clearListenTimers();
    this.lastPartialTranscript = '';
    this.sttRecoverAttempted = false;
    this.sttSessionId++;
    const sessionId = this.sttSessionId;
    this.activeSttSessionId = sessionId;
    this.sttSessionStartedAt = Date.now();
    this.setState('LISTENING');
    const maxMs = options?.maxMs ?? MAX_LISTEN_MS;
    if (this.wakeListenActive) {
      const elapsed = Date.now() - (options?.wakeT0 ?? Date.now());
      console.log(`[WAKE] LISTEN_START ms=${elapsed}`);
      this.logEvent(`[WAKE] LISTEN_START ms=${elapsed}`);
    } else {
      this.logEvent(`LISTENING_START (en-IN, max 6s, session=${sessionId})`);
    }

    this.listenTimer = setTimeout(() => {
      if (this.activeSttSessionId === sessionId) {
        void this.handleMaxListenReached();
      }
    }, maxMs);

    this.sttReadyTimer = setTimeout(() => {
      if (
        this.activeSttSessionId === sessionId &&
        this.state === 'LISTENING' &&
        !this.sttRecoverAttempted
      ) {
        this.sttRecoverAttempted = true;
        this.recoveringStt = true;
        this.logEvent('STT_RECOVER step=destroy');
        try {
          ExpoSpeechRecognitionModule.abort();
        } catch {
          // ignore
        }
        this.sttRecoverTimer = setTimeout(() => {
          this.recoveringStt = false;
          if (this.state !== 'LISTENING' || this.activeSttSessionId !== sessionId) return;
          this.logEvent('STT_RECOVER step=recreate_start');
          try {
            this.recognizerPotentiallyActive = true;
            ExpoSpeechRecognitionModule.start({
              lang: 'en-IN',
              interimResults: true,
              continuous: false,
            });
            this.logEvent('STT_START_CALLED (recover)');
            this.sttPostRecoverTimer = setTimeout(() => {
              if (this.state === 'LISTENING' && this.activeSttSessionId === sessionId) {
                this.logEvent('STT_RECOVER step=failed');
                this.activeSttSessionId = 0;
                this.recognizerPotentiallyActive = false;
                this.clearListenTimers();
                try {
                  ExpoSpeechRecognitionModule.abort();
                } catch {
                  // ignore
                }
                this.speakDirect('Speech needs a restart. Please close and reopen the app.', 'HIGH');
              }
            }, 1500);
          } catch (err) {
            const msg = err instanceof Error ? err.message : JSON.stringify(err);
            this.logEvent(`STT_RECOVER_ERR: ${msg}`);
          }
        }, 300);
      }
    }, 1500);

    try {
      this.recognizerPotentiallyActive = true;
      ExpoSpeechRecognitionModule.start({
        lang: 'en-IN',
        interimResults: true,
        continuous: false,
      });
      this.logEvent(`STT_START_CALLED session=${sessionId}`);
    } catch (err) {
      this.clearListenTimers();
      this.activeSttSessionId = 0;
      this.recognizerPotentiallyActive = false;
      const msg = err instanceof Error ? err.message : JSON.stringify(err);
      this.logEvent(`STT_START_ERR: ${msg}`);
      this.notifyDiagnosticError(`STT_START_ERR: ${msg}`);
      this.speakListenFailedOnce();
    }
  }

  /**
   * Cancel active listening and return to IDLE.
   */
  public async cancelListening(): Promise<void> {
    this.clearListenTimers();
    this.activeSttSessionId = 0;
    this.recognizerPotentiallyActive = false;
    this.lastPartialTranscript = '';
    this.logEvent('LISTENING_CANCELLED');
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // Ignore abort errors when resetting
    }
    this.resolveActiveListen([]);
    this.resolvePendingListenWaiter('');
    this.setState('IDLE');
  }

  private resolveActiveListen(candidates: string[]): void {
    const resolver = this.activeListenResolve;
    if (!resolver) return;
    this.activeListenResolve = null;
    resolver(candidates);
  }

  private waitUntilTtsIdle(): Promise<void> {
    if (this.state !== 'SPEAKING' && !this.ttsActiveUtterance && this.arbiter.getQueue().length === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 12000);
      this.ttsIdleWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private notifyTtsIdleWaiters(): void {
    if (this.ttsIdleWaiters.length === 0) return;
    const waiters = this.ttsIdleWaiters.splice(0, this.ttsIdleWaiters.length);
    for (const w of waiters) {
      w();
    }
  }

  public async speakAndWait(
    text: string,
    priority: SpeechMessage['priority'],
    subPriority?: number
  ): Promise<void> {
    this.arbiter.enqueue({ text, priority, subPriority });
    await this.waitUntilTtsIdle();
  }

  public async recreateRecognizer(): Promise<void> {
    this.logEvent('STT_RECOVER step=nav_destroy');
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    this.logEvent('STT_RECOVER step=nav_recreated');
  }

  public hasPendingNavQuestion(): boolean {
    return this.pendingNavQuestion !== null;
  }

  public setPendingNavQuestion(
    kind: 'confirm' | 'choice',
    onAnswer: (transcript: string) => void,
    onCancel?: () => void
  ): void {
    if (this.pendingNavQuestion) {
      this.clearPendingNavQuestion('replaced');
    }
    const timeoutTimer = setTimeout(() => {
      this.clearPendingNavQuestion('timeout');
    }, 20000);
    this.pendingNavQuestion = { kind, onAnswer, onCancel, timeoutTimer };
    console.log(`[NAV] PENDING_SET kind=${kind}`);
  }

  public clearPendingNavQuestion(reason: string): void {
    const pending = this.pendingNavQuestion;
    if (!pending) return;
    if (pending.timeoutTimer) {
      clearTimeout(pending.timeoutTimer);
    }
    this.pendingNavQuestion = null;
    console.log(`[NAV] PENDING_CLEAR reason=${reason}`);
    this.resolvePendingListenWaiter('');
    pending.onCancel?.();
  }

  private resolvePendingListenWaiter(transcript: string): void {
    const waiter = this.pendingListenWaiter;
    if (!waiter) return;
    this.pendingListenWaiter = null;
    waiter(transcript);
  }

  /**
   * Wait for TTS finish + 300ms, then start listening using the exact same
   * mic button path (beepAndWait + startListening) while routing the answer
   * to the pending navigation question.
   */
  public async listenForPendingNavQuestion(
    kind: 'confirm' | 'choice',
    timeoutMs: number
  ): Promise<string> {
    this.suppressWakeRestart = true;
    await this.waitUntilTtsIdle();
    const postTtsBufferMs = this.lastTtsFinishSource === 'fallback' ? 500 : 300;
    const sinceTtsFinish = Date.now() - this.lastTtsFinishAt;
    const remainingWait = Math.max(0, postTtsBufferMs - sinceTtsFinish);
    if (remainingWait > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, remainingWait));
    }

    if (!this.pendingNavQuestion) {
      return '';
    }

    return new Promise<string>((resolve) => {
      this.pendingListenWaiter = resolve;
      this.sttRetryUsed = false;
      this.failureSpokenThisTap = false;
      void (async () => {
        try {
          if (this.state === 'LISTENING') {
            await this.cancelListening();
          }
          await this.beepAndWait();
          if (!this.pendingNavQuestion) {
            this.resolvePendingListenWaiter('');
            return;
          }
          await this.startListening({ maxMs: timeoutMs });
        } catch {
          this.resolvePendingListenWaiter('');
        }
      })();
    });
  }

  public getLastNavListenMeta(): { elapsed: number; endReason: string } {
    return { ...this.lastNavListenMeta };
  }

  public resumeWakeAfterNavFlow(): void {
    this.suppressWakeRestart = false;
    if (this.wakeResumeTimer) {
      clearTimeout(this.wakeResumeTimer);
    }
    this.wakeResumeTimer = setTimeout(() => {
      this.wakeResumeTimer = null;
      if (!this.suppressWakeRestart && this.state === 'IDLE') {
        void this.wakeService.restartAfterCommandStt();
      }
    }, 300);
  }

  public async listenCandidates(
    timeoutMs: number = 10000,
    skipBeep: boolean = false,
    options?: { suppressWakeRestart?: boolean; cueMode?: 'beep' | 'nav' | 'none' }
  ): Promise<string[]> {
    const cueMode = options?.cueMode ?? (skipBeep ? 'none' : 'beep');
    if (options?.suppressWakeRestart !== undefined) {
      this.suppressWakeRestart = options.suppressWakeRestart;
    }
    if (this.wakeResumeTimer) {
      clearTimeout(this.wakeResumeTimer);
      this.wakeResumeTimer = null;
    }

    console.log(`[NAV] LISTEN_REQUEST timeoutMs=${timeoutMs} skipBeep=${skipBeep} cueMode=${cueMode}`);

    const ttsWaitStart = Date.now();
    // Never start listening inside the same tick as TTS finish; wait for TTS finish + 300ms
    await this.waitUntilTtsIdle();
    const ttsWaitMs = Date.now() - ttsWaitStart;
    const ttsDoneAt = Date.now();
    console.log(`[NAV] TTS_DONE_EVENT source=${this.lastTtsFinishSource} ms=${ttsWaitMs}`);

    const postTtsBufferMs = this.lastTtsFinishSource === 'fallback' ? 500 : 300;
    const sinceTtsFinish = Date.now() - this.lastTtsFinishAt;
    const remainingWait = Math.max(0, postTtsBufferMs - sinceTtsFinish);
    if (remainingWait > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, remainingWait));
    }

    if (this.state === 'LISTENING') {
      await this.cancelListening();
    }
    await this.wakeService.stopForCommandStt();
    await this.releasePreviousRecognizer();

    const available = this.checkRecognitionAvailable();
    if (!available) {
      this.logEvent('RECOGNIZER_UNAVAILABLE');
      this.lastNavListenMeta = { elapsed: 0, endReason: 'unavailable' };
      console.log('[NAV] LISTEN_END reason=unavailable elapsed=0 text_len=0');
      return [];
    }

    const hasPermission = await this.ensureSpeechPermission();
    if (!hasPermission) {
      this.logEvent('PERMISSION_DENIED');
      this.lastNavListenMeta = { elapsed: 0, endReason: 'permission_denied' };
      console.log('[NAV] LISTEN_END reason=permission_denied elapsed=0 text_len=0');
      return [];
    }

    if (cueMode === 'beep') {
      await this.beepAndWait();
    } else if (cueMode === 'nav') {
      await playNavStartCue();
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }

    return new Promise<string[]>((resolve) => {
      this.clearListenTimers();
      this.lastPartialTranscript = '';
      this.sttRecoverAttempted = false;
      this.sttSessionId++;
      this.activeSttSessionId = this.sttSessionId;
      this.sttSessionStartedAt = Date.now();
      this.recognizerPotentiallyActive = true;
      this.activeListenResolve = resolve;
      this.setState('LISTENING');
      this.logEvent(`LISTENING_START (en-IN, max ${Math.round(timeoutMs / 1000)}s, nav)`);

      this.listenTimer = setTimeout(() => {
        if (this.state !== 'LISTENING') return;
        this.logEvent(`LISTEN_MAX_${Math.round(timeoutMs / 1000)}S_REACHED`);
        try {
          ExpoSpeechRecognitionModule.stop();
        } catch {
          // ignore
        }
        this.postStopTimer = setTimeout(() => {
          if (this.state === 'LISTENING') {
            const elapsed = Date.now() - this.sttSessionStartedAt;
            const partial = this.lastPartialTranscript.trim();
            this.lastPartialTranscript = '';
            this.lastNavListenMeta = { elapsed, endReason: 'timeout' };
            console.log(`[NAV] LISTEN_END reason=timeout elapsed=${elapsed} text_len=${partial.length}`);
            this.setState('IDLE');
            this.resolveActiveListen(partial ? [partial] : []);
          }
        }, POST_STOP_GRACE_MS);
      }, timeoutMs);

      this.sttReadyTimer = setTimeout(() => {
        if (this.state === 'LISTENING' && !this.sttRecoverAttempted) {
          this.sttRecoverAttempted = true;
          this.recoveringStt = true;
          this.logEvent('STT_RECOVER step=destroy');
          try {
            ExpoSpeechRecognitionModule.abort();
          } catch {
            // ignore
          }
          this.sttRecoverTimer = setTimeout(() => {
            this.recoveringStt = false;
            if (this.state !== 'LISTENING') return;
            this.logEvent('STT_RECOVER step=recreate_start');
            try {
              ExpoSpeechRecognitionModule.start({
                lang: 'en-IN',
                interimResults: true,
                continuous: false,
              });
              this.logEvent('STT_START_CALLED (recover)');
            } catch (err) {
              const msg = err instanceof Error ? err.message : JSON.stringify(err);
              this.logEvent(`STT_RECOVER_ERR: ${msg}`);
              const elapsed = Date.now() - this.sttSessionStartedAt;
              this.lastNavListenMeta = { elapsed, endReason: 'recover_error' };
              console.log(`[NAV] LISTEN_END reason=recover_error elapsed=${elapsed} text_len=0`);
              this.clearListenTimers();
              this.setState('IDLE');
              this.resolveActiveListen([]);
            }
          }, 300);
        }
      }, 1500);

      try {
        console.log(`[NAV] MIC_OPEN ms=${Date.now() - ttsDoneAt}`);
        ExpoSpeechRecognitionModule.start({
          lang: 'en-IN',
          interimResults: true,
          continuous: false,
        });
        this.logEvent('STT_START_CALLED');
      } catch (err) {
        this.clearListenTimers();
        const msg = err instanceof Error ? err.message : JSON.stringify(err);
        this.logEvent(`STT_START_ERR: ${msg}`);
        const elapsed = Date.now() - this.sttSessionStartedAt;
        this.lastNavListenMeta = { elapsed, endReason: 'start_error' };
        console.log(`[NAV] LISTEN_END reason=start_error elapsed=${elapsed} text_len=0`);
        this.setState('IDLE');
        this.resolveActiveListen([]);
      }
    });
  }

  public async listenOnce(
    timeoutMs: number = 7000,
    skipBeep: boolean = false,
    options?: { suppressWakeRestart?: boolean; cueMode?: 'beep' | 'nav' | 'none' }
  ): Promise<string> {
    const candidates = await this.listenCandidates(timeoutMs, skipBeep, options);
    return candidates[0] ?? '';
  }

  /**
   * Called by WakeWordService when "Hey Netra" is detected.
   * Defers up to 1.5s if TAKE_PHOTO is in progress (W3), pauses speech & active module,
   * and starts command listening with no beep/delay (W4).
   */
  public async handleWakeTriggered(inlineCommand: string | null): Promise<void> {
    const t0 = Date.now();
    const wasSpeaking = this.state === 'SPEAKING' || this.ttsActiveUtterance;
    this.sttRetryUsed = false;
    this.failureSpokenThisTap = false;
    // W3: Defer wake until TAKE_PHOTO finishes (max 1.5s)
    const photoDeadline = t0 + 1500;
    while (
      this.registry.getAll().some((m) => m.isTakingPhoto?.() ?? false) &&
      Date.now() < photoDeadline
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }

    // Pause speech and active module without clearing (W3)
    const pausedSpeech = this.arbiter.pause();
    const pausedChunks = [...this.pendingChunks];
    const pausedChunkIdx = this.currentChunkIndex;
    const pausedTotalChunks = this.totalChunks;
    this.pendingChunks = [];

    if (this.state === 'SPEAKING') {
      this.speechCancelled = true;
      this.performStopSpeaking();
    }

    const activeMod = this.activeModuleId ? this.registry.get(this.activeModuleId) : undefined;
    const moduleToken = activeMod?.pause?.() ?? null;

    if (pausedSpeech || pausedChunks.length > 0 || moduleToken) {
      this.pausedContext = {
        pausedSpeech,
        pendingChunks: pausedChunks,
        currentChunkIndex: pausedChunkIdx,
        totalChunks: pausedTotalChunks,
        moduleToken,
        moduleId: moduleToken?.moduleId ?? this.activeModuleId,
      };
      this.wakeService.startPausedTaskTimer();
    }

    const pauseMs = Date.now() - t0;
    const taskLabel = this.pausedContext?.moduleId ?? this.activeModuleId ?? 'speech';
    if (wasSpeaking || this.pausedContext) {
      this.logEvent(`[WAKE] DETECTED_WHILE_SPEAKING task=${taskLabel} speech_paused_ms=${pauseMs}`);
      this.logEvent(`[VC] INTERRUPT task=${taskLabel} chunk=${pausedChunkIdx}`);
    }
    console.log(`[WAKE] SPEECH_PAUSED ms=${pauseMs}`);
    this.logEvent(`[WAKE] SPEECH_PAUSED ms=${pauseMs}`);

    if (inlineCommand) {
      this.wakeService.enterExecuting();
      this.setState('PROCESSING');
      await this.handleWakeTranscript(inlineCommand);
      return;
    }

    this.wakeService.enterCommandListening();
    await this.startListening({ fromWake: true, maxMs: 5000, wakeT0: t0 });
  }

  private async handleWakeTranscript(cleaned: string): Promise<void> {
    const lower = cleaned.toLowerCase().trim();
    this.wakeCommandActive = true;
    this.wakeService.clearPausedTaskTimer();
    this.wakeService.enterExecuting();

    // W3: During SOS countdown, only listen for stop/cancel or emergency
    if (this.sosCountingDown) {
      if (/\b(stop|cancel|abort|no)\b/i.test(lower)) {
        for (const l of this.listeners) {
          l.onTranscript?.(cleaned);
        }
        this.pausedContext = null;
        this.setState('IDLE');
        return;
      }
      if (/\bemergency\b|\bhelp me\b/i.test(lower)) {
        for (const l of this.listeners) {
          l.onTranscript?.(cleaned);
        }
        this.setState('IDLE');
        return;
      }
      this.setState('IDLE');
      return;
    }

    // W5: Stop -> clear paused task & speech
    if (/\b(stop|cancel|stop reading|stop scanning|stop detect)\b/i.test(lower)) {
      this.pausedContext = null;
      this.activeModuleId = null;
      await this.handleTranscriptInternal(cleaned, 'en-IN');
      return;
    }

    // W5: Repeat -> restart current chunk
    if (/^\s*repeat\s*$/i.test(lower) && this.pausedContext) {
      this.resumePausedContext('repeat');
      return;
    }

    // W5: Read again -> take a new photo
    if (/^\s*read\s+again\s*$/i.test(lower)) {
      this.pausedContext = null;
      await this.handleTranscriptInternal('read text', 'en-IN');
      return;
    }

    // W5: Setting -> apply and resume
    const settingAction = parseSettingsVoiceCommand(lower, false);
    const isReadRate = /\bread\s+(slower|faster)\b/i.test(lower);
    if (settingAction || isReadRate || (this.wakeSettingHandler && this.wakeSettingHandler(cleaned))) {
      if (this.pausedContext) {
        this.pendingResumeAfterSpeech = true;
      }
      if (isReadRate) {
        await this.handleTranscriptInternal(cleaned, 'en-IN');
      } else {
        for (const l of this.listeners) {
          l.onTranscript?.(cleaned);
        }
        if (this.state === 'PROCESSING' || this.state === 'LISTENING') {
          this.setState('IDLE');
        }
      }
      return;
    }

    // W5: New command -> replace paused task cleanly
    if (this.pausedContext) {
      this.pausedContext = null;
      cameraService.release('wake_new_command');
    }
    await this.handleTranscriptInternal(cleaned, 'en-IN');
  }

  public resumePausedContext(reason: string): void {
    const ctx = this.pausedContext;
    this.pausedContext = null;
    this.pendingResumeAfterSpeech = false;
    this.wakeService.clearPausedTaskTimer();

    if (!ctx) {
      if (this.state !== 'IDLE') {
        this.setState('IDLE');
      } else {
        void this.wakeService.restartAfterCommandStt();
      }
      return;
    }

    this.wakeService.enterResuming();
    const taskName = ctx.moduleId ?? 'speech';
    const pos = ctx.moduleToken?.position ?? `chunk=${ctx.currentChunkIndex}`;
    console.log(`[WAKE] RESUME task=${taskName} position=${pos} reason=${reason}`);
    this.logEvent(`[WAKE] RESUME task=${taskName} position=${pos} reason=${reason}`);
    this.logEvent(`[VC] RESUME chunk=${ctx.currentChunkIndex} sentence=${ctx.moduleToken?.position ?? 0}`);

    this.speechCancelled = false;

    if (ctx.moduleToken && ctx.moduleId) {
      const mod = this.registry.get(ctx.moduleId);
      const resumedMsgs = mod?.resume?.(ctx.moduleToken);
      if (Array.isArray(resumedMsgs) && resumedMsgs.length > 0) {
        this.totalChunks = resumedMsgs.length;
        this.currentChunkIndex = 1;
        this.pendingChunks = resumedMsgs.slice(1);
        this.arbiter.enqueue(resumedMsgs[0]);
        return;
      }
    }

    if (ctx.pausedSpeech || ctx.pendingChunks.length > 0) {
      this.totalChunks = ctx.totalChunks;
      this.currentChunkIndex = ctx.currentChunkIndex;
      this.pendingChunks = ctx.pendingChunks;
      if (ctx.pausedSpeech) {
        this.arbiter.resume(ctx.pausedSpeech);
      } else if (this.pendingChunks.length > 0) {
        const next = this.pendingChunks.shift()!;
        this.arbiter.enqueue(next);
      }
      return;
    }

    this.setState('IDLE');
  }

  /**
   * Speech ended or transcript received -> process via ModuleRegistry.
   */
  public async handleTranscript(transcript: string, lang: string = 'en-IN'): Promise<void> {
    if (this.state !== 'LISTENING' && this.state !== 'PROCESSING') return;

    const cleaned = transcript.trim();
    if (this.wakeListenActive) {
      this.wakeListenActive = false;
      if (!cleaned) {
        this.resumePausedContext('empty_transcript');
        return;
      }
      await this.handleWakeTranscript(cleaned);
      return;
    }

    await this.handleTranscriptInternal(cleaned, lang);
  }

  private async handleTranscriptInternal(cleaned: string, lang: string = 'en-IN'): Promise<void> {
    if (this.pendingNavQuestion) {
      const pending = this.pendingNavQuestion;
      console.log(`[NAV] PENDING_ANSWER kind=${pending.kind} len=${cleaned.length}`);
      this.logEvent(`[NAV] PENDING_ANSWER kind=${pending.kind} len=${cleaned.length}`);
      this.setState('IDLE');
      this.resolvePendingListenWaiter(cleaned);
      pending.onAnswer(cleaned);
      return;
    }

    if (!cleaned) {
      this.logEvent('EMPTY_TRANSCRIPT');
      this.notifyDiagnosticError('EMPTY_TRANSCRIPT');
      this.speakDirect("I didn't catch that, please try again", 'NORMAL');
      return;
    }

    const matched = matchIntent(cleaned);

    // ── Fast local answers: time, date (no network, no module dispatch) ──────
    if (matched.intent === 'query_time' && matched.confidence >= 0.7) {
      console.log('[AI] REQUEST kind=time');
      const speech = getTimeSpeech();
      console.log('[AI] RESULT status=ok ms=0');
      this.setState('PROCESSING');
      this.speakDirect(speech, 'HIGH');
      return;
    }
    if (matched.intent === 'query_date' && matched.confidence >= 0.7) {
      console.log('[AI] REQUEST kind=date');
      const speech = getDateSpeech();
      console.log('[AI] RESULT status=ok ms=0');
      this.setState('PROCESSING');
      this.speakDirect(speech, 'HIGH');
      return;
    }

    // ── Weather: via backend /weather (location required) ───────────────────
    if (matched.intent === 'query_weather' && matched.confidence >= 0.7) {
      console.log('[AI] REQUEST kind=weather');
      this.setState('PROCESSING');
      void (async () => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const Location = require('expo-location') as any;
          const { status } = await Location.requestForegroundPermissionsAsync();
          if (status !== 'granted') {
            this.speakDirect('I need your location for the weather. Please allow location access in settings.', 'HIGH');
            this.setState('IDLE');
            return;
          }
          const loc = await Location.getLastKnownPositionAsync({});
          const pos = loc ?? await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy?.Low ?? 4 });
          if (!pos) {
            this.speakDirect('I need internet for the weather.', 'HIGH');
            this.setState('IDLE');
            return;
          }
          const speech = await handleWeather(pos.coords.latitude, pos.coords.longitude);
          this.speakDirect(speech || 'I need internet for the weather.', 'HIGH');
        } catch {
          this.speakDirect('I need internet for the weather.', 'HIGH');
        } finally {
          if (this.state === 'PROCESSING') this.setState('IDLE');
        }
      })();
      return;
    }

    // ── AI fallback: ask_ai for general questions ────────────────────────────
    // Requires >= 4 words, a question word, and never fires for commands/near-commands.
    // Do not start a Gemini call while a scan or navigation is active unless explicitly asked.
    const explicitAsk = /^\s*(ask|question|what is this|describe|what is in front of me)\b/i.test(cleaned);
    if (shouldRouteToAskAi(cleaned, matched) && (!this.obstacleOrNavActive || explicitAsk)) {
      console.log('[AI] REQUEST kind=ask');
      this.setState('PROCESSING');
      void (async () => {
        try {
          const answer = await handleAskAi(cleaned, { lang });
          if (answer) {
            this.speakDirect(answer, 'NORMAL');
          }
        } catch {
          this.speakDirect("I can't answer that right now.", 'NORMAL');
        } finally {
          if (this.state === 'PROCESSING') this.setState('IDLE');
        }
      })();
      return;
    }

    if (matched.intent === 'read_text') this.activeModuleId = 'text';
    else if (matched.intent === 'detect_objects') this.activeModuleId = 'obstacle';
    else if (matched.intent === 'navigate') this.activeModuleId = 'navigation';
    else if (matched.intent === 'check_currency') this.activeModuleId = 'currency';

    this.speechCancelled = false;
    const sessionId = ++this.readingSessionId;
    this.setState('PROCESSING');
    this.logEvent(`PROCESSING: "${cleaned}"`);

    for (const l of this.listeners) {
      l.onTranscript?.(cleaned);
    }

    let spokeViaCue = false;
    const featureCtx = {
      transcript: cleaned,
      lang,
      speakCue: (
        text: string,
        priority?: SpeechMessage['priority'],
        options?: { subPriority?: number; rate?: number; id?: string; maxAgeMs?: number }
      ) => {
        if (this.speechCancelled || sessionId !== this.readingSessionId) {
          this.logEvent(`SPEAK_CUE_SKIP: "${text}" reason=cancelled`);
          return;
        }
        spokeViaCue = true;
        const effectivePriority = priority ?? 'NORMAL';
        const isUntaggedCue = priority === undefined;
        this.logEvent(`SPEAK_CUE (${effectivePriority}): "${text}"`);
        const now = Date.now();
        const expiresAt = options?.maxAgeMs
          ? now + options.maxAgeMs
          : effectivePriority === 'NORMAL'
            ? now + 3000
            : now + 8000;
        this.arbiter.enqueue({
          id: options?.id ?? (isUntaggedCue ? '__cue__' : undefined),
          text,
          priority: effectivePriority,
          subPriority: options?.subPriority,
          rate: options?.rate,
          timestamp: now,
          expiresAt,
        });
      },
      logDebug: (msg: string) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          this.logEvent(msg);
        }
      },
    };
    const isObstacleContinue =
      this.activeModuleId === 'obstacle' && /^\s*(continue|keep going)\s*$/i.test(cleaned);
    console.log(`[REL] FEATURE_START name=${isObstacleContinue ? 'obstacle' : 'voice_dispatch'}`);
    let messages;
    try {
      messages = isObstacleContinue
        ? ((await this.registry.get('obstacle')?.handle(featureCtx)) ?? [])
        : await this.registry.dispatchWithFallback(featureCtx, 10000);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.log(`[REL] FEATURE_FAIL name=${this.activeModuleId ?? 'voice_dispatch'} reason=${reason}`);
      throw err;
    }

    if (this.speechCancelled || sessionId !== this.readingSessionId) {
      this.logEvent('DISPATCH_DROPPED reason=cancelled');
      console.log(`[REL] FEATURE_OK name=${this.activeModuleId ?? 'voice_dispatch'} reason=cancelled`);
      return;
    }

    if (messages.length === 0) {
      if (spokeViaCue) {
        console.log(`[REL] FEATURE_OK name=${this.activeModuleId ?? 'voice_dispatch'} reason=speak_cue`);
        this.logEvent('HANDLED_VIA_SPEAK_CUE');
        if (this.state === 'PROCESSING') {
          this.setState('IDLE');
        }
      } else {
        console.log(`[REL] FEATURE_FAIL name=${this.activeModuleId ?? 'voice_dispatch'} reason=unmatched`);
        this.totalChunks = 1;
        this.currentChunkIndex = 1;
        this.speakDirect("I'm not sure. Please try again.", 'NORMAL');
      }
    } else {
      console.log(`[REL] FEATURE_OK name=${this.activeModuleId ?? 'voice_dispatch'} reason=messages_${messages.length}`);
      // Drop any unspoken queued cues before speaking final results
      this.arbiter.dropQueuedWhere((m) => m.id === '__cue__');
      this.totalChunks = messages.length;
      this.currentChunkIndex = 1;
      this.pendingChunks = messages.slice(1);
      this.logEvent(`CHUNK_START 1/${this.totalChunks}`);
      this.resetWatchdog('chunk_start', Math.max(10000, messages[0].text.length * 120 + 5000));
      this.arbiter.enqueue(messages[0]);
    }
  }

  public onTtsFinished(source: 'finish' | 'fallback' | 'error' = 'finish'): void {
    this.clearTtsFallbackTimer();
    if (this.state !== 'SPEAKING') return;

    this.lastTtsFinishSource = source;
    this.lastTtsFinishAt = Date.now();
    this.ttsActiveUtterance = false;
    this.wakeService.notifyTtsEdge();
    this.logEvent(`TTS_EVENT ${source}`);

    if (this.speechCancelled) {
      if (this.pendingChunks.length > 0) {
        this.logEvent(`CHUNK_SKIP remaining=${this.pendingChunks.length} reason=cancelled`);
      }
      this.pendingChunks = [];
      this.arbiter.flush();
      this.setState('IDLE');
      return;
    }

    if (this.pendingChunks.length > 0 && this.arbiter.getQueue().length < 2) {
      const nextChunk = this.pendingChunks.shift()!;
      this.currentChunkIndex++;
      if (this.activeModuleId === 'text') {
        setReadCursor(Math.max(0, this.currentChunkIndex - 1), 0);
      }
      this.logEvent(`CHUNK_START ${this.currentChunkIndex}/${this.totalChunks}`);
      this.resetWatchdog('chunk_start', Math.max(10000, nextChunk.text.length * 120 + 5000));
      this.arbiter.enqueue({ ...nextChunk, timestamp: Date.now() });
    }
    const next = this.arbiter.onSpeechEnd();
    if (!next) {
      this.setState('IDLE');
      this.notifyTtsIdleWaiters();
    } else {
      this.resetWatchdog('tts_finish', Math.max(10000, next.text.length * 120 + 5000));
    }
  }

  public reset(): void {
    this.speechCancelled = true;
    this.readingSessionId++;
    this.clearListenTimers();
    this.clearTtsFallbackTimer();
    this.lastPartialTranscript = '';
    this.pendingChunks = [];
    this.watchdog.cancel();
    this.performStopSpeaking();
    this.arbiter.flush();
    this.logEvent('CALL cameraService.release()');
    cameraService.release();
    this.logEvent('RESET -> IDLE');
    this.setState('IDLE');
  }

  public destroy(): void {
    this.clearPendingNavQuestion('destroy');
    this.clearListenTimers();
    this.clearTtsFallbackTimer();
    this.watchdog.cancel();
    this.performStopSpeaking();
    this.arbiter.flush();

    for (const sub of this.speechSubscriptions) {
      sub?.remove?.();
    }
    this.speechSubscriptions = [];

    for (const sub of this.ttsSubscriptions) {
      sub?.remove?.();
    }
    this.ttsSubscriptions = [];

    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // ignore
    }
    void this.wakeService.destroy();
  }

  private checkStartupAvailability(): void {
    try {
      this.recognitionAvailable = ExpoSpeechRecognitionModule.isRecognitionAvailable();
      this.logEvent(`STARTUP_RECOGNITION_AVAILABLE=${this.recognitionAvailable}`);
      if (typeof ExpoSpeechRecognitionModule.getSpeechRecognitionServices === 'function') {
        const services = ExpoSpeechRecognitionModule.getSpeechRecognitionServices();
        this.logEvent(`STARTUP_SERVICES=${JSON.stringify(services)}`);
      }
    } catch (err) {
      this.recognitionAvailable = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.logEvent(`STARTUP_AVAIL_ERR=${msg}`);
    }
  }

  private checkRecognitionAvailable(): boolean {
    try {
      this.recognitionAvailable = ExpoSpeechRecognitionModule.isRecognitionAvailable();
      this.logEvent(`IS_RECOGNITION_AVAILABLE=${this.recognitionAvailable}`);
      return this.recognitionAvailable;
    } catch {
      return this.recognitionAvailable;
    }
  }

  private bindSpeechListeners(): void {
    const subStart = ExpoSpeechRecognitionModule.addListener('start', () => {
      if (this.activeSttSessionId === 0) return;
      if (this.sttReadyTimer) {
        clearTimeout(this.sttReadyTimer);
        this.sttReadyTimer = null;
      }
      if (this.sttPostRecoverTimer) {
        clearTimeout(this.sttPostRecoverTimer);
        this.sttPostRecoverTimer = null;
      }
      this.recoveringStt = false;
      this.logEvent(`STT_EVENT start (onReadyForSpeech) session=${this.activeSttSessionId}`);
    });

    const subSpeechStart = ExpoSpeechRecognitionModule.addListener('speechstart', () => {
      if (this.activeSttSessionId === 0) return;
      this.logEvent('STT_EVENT speechstart (onBeginningOfSpeech)');
    });

    const subResult = ExpoSpeechRecognitionModule.addListener(
      'result',
      (e: ExpoSpeechRecognitionResultEvent) => {
        if (this.activeSttSessionId === 0) return;
        const transcript = e.results?.[0]?.transcript ?? '';
        this.logEvent(`STT_EVENT result isFinal=${e.isFinal} "${transcript}"`);
        if (transcript.trim()) {
          this.lastPartialTranscript = transcript;
        }
        if (this.state !== 'LISTENING') return;
        const trimmed = transcript.trim();
        if (this.activeListenResolve && trimmed.length > 0) {
          console.log(
            `[NAV] LISTEN_RESULT len=${trimmed.length} isFinal=${e.isFinal} ms=${Date.now() - this.sttSessionStartedAt}`
          );
          if (
            !e.isFinal &&
            /\b(yes|yeah|yep|ok|okay|sure|start|go|ahead|correct|right|haan|haa|houdu|avunu|no|nope|cancel|stop|don't|dont|wrong|nahi|illa|beda|one|first|two|second|three|third|last|repeat|next|none|1|2|3)\b/i.test(
              trimmed
            )
          ) {
            if (this.partialStableTimer) clearTimeout(this.partialStableTimer);
            this.partialStableTimer = setTimeout(() => {
              this.partialStableTimer = null;
              if (this.state === 'LISTENING' && this.activeListenResolve) {
                const stableText = this.lastPartialTranscript.trim();
                if (stableText) {
                  try {
                    ExpoSpeechRecognitionModule.stop();
                  } catch {
                    // ignore
                  }
                  this.postStopTimer = setTimeout(() => {
                    if (this.state === 'LISTENING' && this.activeListenResolve) {
                      const elapsed = Date.now() - this.sttSessionStartedAt;
                      this.clearListenTimers();
                      this.activeSttSessionId = 0;
                      this.recognizerPotentiallyActive = false;
                      this.lastPartialTranscript = '';
                      this.lastNavListenMeta = { elapsed, endReason: 'partial_stable' };
                      console.log(
                        `[NAV] LISTEN_END reason=partial_stable elapsed=${elapsed} text_len=${stableText.length}`
                      );
                      this.setState('IDLE');
                      this.resolveActiveListen([stableText]);
                    }
                  }, POST_STOP_GRACE_MS);
                }
              }
            }, 600);
          }
        }
        if (e.isFinal) {
          const elapsed = Date.now() - this.sttSessionStartedAt;
          this.clearListenTimers();
          this.activeSttSessionId = 0;
          this.recognizerPotentiallyActive = false;
          this.lastPartialTranscript = '';
          if (this.activeListenResolve) {
            const allCandidates = (e.results ?? [])
              .map((r) => r.transcript?.trim() ?? '')
              .filter((t) => t.length > 0);
            if (allCandidates.length === 0 && trimmed) {
              allCandidates.push(trimmed);
            }
            const totalLen = allCandidates[0]?.length ?? 0;
            this.lastNavListenMeta = { elapsed, endReason: 'result' };
            console.log(`[NAV] LISTEN_END reason=result elapsed=${elapsed} text_len=${totalLen}`);
            this.setState('IDLE');
            this.resolveActiveListen(allCandidates);
            return;
          }
          void this.handleTranscript(transcript, 'en-IN');
        }
      }
    );

    const subError = ExpoSpeechRecognitionModule.addListener(
      'error',
      (e: ExpoSpeechRecognitionErrorEvent) => {
        const detail = `error=${e.error} code=${e.code ?? 'none'} message="${e.message}"`;
        this.logEvent(`STT_EVENT error ${detail}`);
        if (this.releaseWaiterResolve) {
          this.releaseWaiterResolve();
          return;
        }
        if (this.activeSttSessionId === 0 || this.state !== 'LISTENING') return;
        if (e.error === 'aborted' && this.recoveringStt) {
          return;
        }

        const elapsed = Date.now() - this.sttSessionStartedAt;
        this.clearListenTimers();
        this.recognizerPotentiallyActive = false;
        this.activeSttSessionId = 0;

        const partial = this.lastPartialTranscript.trim();
        this.lastPartialTranscript = '';

        if (!partial && elapsed < 1500 && !this.sttRetryUsed && !this.activeListenResolve) {
          this.logEvent(`[VC] STT_FAILED reason=${e.error} ms=${elapsed}`);
          this.scheduleInstantRetry();
          return;
        }

        if (e.error === 'aborted') {
          if (this.activeListenResolve) {
            this.lastNavListenMeta = { elapsed, endReason: 'aborted' };
            console.log(`[NAV] LISTEN_END reason=aborted elapsed=${elapsed} text_len=0`);
            this.setState('IDLE');
            this.resolveActiveListen([]);
            return;
          }
          if (this.pendingNavQuestion) {
          const elapsed = Date.now() - this.sttSessionStartedAt;
          if (partial) {
            void this.handleTranscript(partial, 'en-IN');
            return;
          }
          const reason = `${e.error}_${e.code ?? 'none'}`;
          this.lastNavListenMeta = { elapsed, endReason: reason };
          console.log(`[NAV] PENDING_ANSWER kind=${this.pendingNavQuestion.kind} len=0 reason=error_${reason}`);
          this.setState('IDLE');
          const pending = this.pendingNavQuestion;
          this.resolvePendingListenWaiter('');
          pending.onAnswer('');
          return;
        }

        if (this.wakeListenActive) {
            this.wakeListenActive = false;
            this.resumePausedContext('stt_aborted');
            return;
          }
          this.setState('IDLE');
          return;
        }

        if (this.activeListenResolve) {
          const reason = `${e.error}_${e.code ?? 'none'}`;
          this.lastNavListenMeta = { elapsed, endReason: reason };
          console.log(`[NAV] LISTEN_END reason=error_${reason} elapsed=${elapsed} text_len=${partial.length}`);
          this.setState('IDLE');
          this.resolveActiveListen(partial ? [partial] : []);
          return;
        }

        if (this.pendingNavQuestion) {
          const elapsed = Date.now() - this.sttSessionStartedAt;
          if (partial) {
            void this.handleTranscript(partial, 'en-IN');
            return;
          }
          const reason = `${e.error}_${e.code ?? 'none'}`;
          this.lastNavListenMeta = { elapsed, endReason: reason };
          console.log(`[NAV] PENDING_ANSWER kind=${this.pendingNavQuestion.kind} len=0 reason=error_${reason}`);
          this.setState('IDLE');
          const pending = this.pendingNavQuestion;
          this.resolvePendingListenWaiter('');
          pending.onAnswer('');
          return;
        }

        if (this.wakeListenActive) {
          this.wakeListenActive = false;
          this.resumePausedContext('stt_error');
          return;
        }

        this.notifyDiagnosticError(`STT [${e.error}/${e.code ?? ''}]: ${e.message}`);
        this.speakListenFailedOnce();
      }
    );

    const subEnd = ExpoSpeechRecognitionModule.addListener('end', () => {
      this.logEvent('STT_EVENT end');
      if (this.releaseWaiterResolve) {
        this.releaseWaiterResolve();
        return;
      }
      if (this.activeSttSessionId === 0 || this.state !== 'LISTENING') return;

      const elapsed = Date.now() - this.sttSessionStartedAt;
      this.clearListenTimers();
      this.recognizerPotentiallyActive = false;
      this.activeSttSessionId = 0;

      if (this.activeListenResolve) {
        const text = this.lastPartialTranscript.trim();
        this.lastPartialTranscript = '';
        const endReason = text ? 'result' : 'no-speech';
        this.lastNavListenMeta = { elapsed, endReason };
        console.log(`[NAV] LISTEN_END reason=${endReason} elapsed=${elapsed} text_len=${text.length}`);
        this.setState('IDLE');
        this.resolveActiveListen(text ? [text] : []);
        return;
      }

      if (this.lastPartialTranscript.trim()) {
        const text = this.lastPartialTranscript;
        this.lastPartialTranscript = '';
        void this.handleTranscript(text, 'en-IN');
      } else if (elapsed < 1500 && !this.sttRetryUsed) {
        this.logEvent(`[VC] STT_FAILED reason=instant_end ms=${elapsed}`);
        this.scheduleInstantRetry();
      } else if (this.pendingNavQuestion) {
        this.lastNavListenMeta = { elapsed, endReason: 'no-speech' };
        console.log(`[NAV] PENDING_ANSWER kind=${this.pendingNavQuestion.kind} len=0 reason=no-speech`);
        this.setState('IDLE');
        const pending = this.pendingNavQuestion;
        this.resolvePendingListenWaiter('');
        pending.onAnswer('');
      } else if (this.wakeListenActive) {
        this.wakeListenActive = false;
        this.resumePausedContext('empty_end');
      } else {
        this.notifyDiagnosticError('STT_END: no speech recognized');
        this.speakListenFailedOnce();
      }
    });

    this.speechSubscriptions.push(subStart, subSpeechStart, subResult, subError, subEnd);
  }

  private bindTtsListeners(): void {
    const onStart = () => {
      this.ttsActiveUtterance = true;
      this.wakeService.notifyTtsEdge();
      this.logEvent('TTS_EVENT start');
      this.resetWatchdog('tts_start');
    };
    const onFinish = () => {
      this.onTtsFinished();
    };
    const onError = () => {
      this.ttsActiveUtterance = false;
      this.logEvent('TTS_EVENT error');
      this.onTtsFinished('error');
    };
    const onCancel = () => {
      this.ttsActiveUtterance = false;
      this.logEvent('TTS_EVENT cancel');
      this.clearTtsFallbackTimer();
    };

    const subStart = Tts.addEventListener('tts-start', onStart) as unknown as {
      remove?: () => void;
    };
    const subFinish = Tts.addEventListener('tts-finish', onFinish) as unknown as {
      remove?: () => void;
    };
    const subError = Tts.addEventListener('tts-error', onError) as unknown as {
      remove?: () => void;
    };
    const subCancel = Tts.addEventListener('tts-cancel', onCancel) as unknown as {
      remove?: () => void;
    };

    if (subStart) this.ttsSubscriptions.push(subStart);
    if (subFinish) this.ttsSubscriptions.push(subFinish);
    if (subError) this.ttsSubscriptions.push(subError);
    if (subCancel) this.ttsSubscriptions.push(subCancel);
  }

  private async ensureSpeechPermission(): Promise<boolean> {
    try {
      const current = await withTimeout(
        ExpoSpeechRecognitionModule.getPermissionsAsync(),
        AWAIT_TIMEOUT_MS,
        'getPermissionsAsync'
      );
      this.logEvent(`PERM_CHECK granted=${current.granted} status=${current.status}`);
      if (current.granted) return true;

      const req = await withTimeout(
        ExpoSpeechRecognitionModule.requestPermissionsAsync(),
        10000,
        'requestPermissionsAsync'
      );
      this.logEvent(`PERM_REQ granted=${req.granted} status=${req.status}`);
      return req.granted;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logEvent(`PERM_ERR=${msg}`);
      return false;
    }
  }

  private async handleMaxListenReached(): Promise<void> {
    if (this.state !== 'LISTENING') return;
    this.logEvent('LISTEN_MAX_6S_REACHED');
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch {
      // Ignore stop failure
    }

    this.postStopTimer = setTimeout(() => {
      if (this.state === 'LISTENING') {
        if (this.lastPartialTranscript.trim()) {
          const text = this.lastPartialTranscript;
          this.lastPartialTranscript = '';
          void this.handleTranscript(text, 'en-IN');
        } else if (this.pendingNavQuestion) {
          this.activeSttSessionId = 0;
          this.recognizerPotentiallyActive = false;
          const elapsed = Date.now() - this.sttSessionStartedAt;
          this.lastNavListenMeta = { elapsed, endReason: 'timeout' };
          console.log(`[NAV] PENDING_ANSWER kind=${this.pendingNavQuestion.kind} len=0 reason=timeout`);
          this.setState('IDLE');
          const pending = this.pendingNavQuestion;
          this.resolvePendingListenWaiter('');
          pending.onAnswer('');
        } else if (this.wakeListenActive) {
          this.wakeListenActive = false;
          this.resumePausedContext('listen_timeout_5s');
        } else {
          this.activeSttSessionId = 0;
          this.recognizerPotentiallyActive = false;
          this.logEvent('STT_NO_RESULT_AFTER_STOP');
          this.notifyDiagnosticError('STT_NO_RESULT_AFTER_STOP (6s)');
          this.speakListenFailedOnce();
        }
      }
    }, POST_STOP_GRACE_MS);
  }

  public speakDirect(
    text: string,
    priority: SpeechMessage['priority'],
    subPriority?: number,
    options?: { id?: string; maxAgeMs?: number; rate?: number }
  ): void {
    // W6: While navigating or scanning, a HIGH/CRITICAL hazard cancels wake listen, speaks hazard, then re-listens once
    if (
      this.wakeListenActive &&
      this.obstacleOrNavActive &&
      (priority === 'CRITICAL' || (priority === 'HIGH' && /very close|stop/i.test(text)))
    ) {
      this.wakeListenActive = false;
      this.wakeHazardRelistenPending = true;
      this.clearListenTimers();
      try {
        ExpoSpeechRecognitionModule.abort();
      } catch {
        // ignore
      }
      this.logEvent('[WAKE] HAZARD_INTERRUPT_LISTEN');
    }
    const now = Date.now();
    this.arbiter.enqueue({
      id: options?.id,
      text,
      priority,
      subPriority,
      rate: options?.rate,
      timestamp: now,
      expiresAt: options?.maxAgeMs ? now + options.maxAgeMs : undefined,
    });
  }

  public setSpeechVolume(volume: number): void {
    try {
      const ttsAny = Tts as unknown as { setDefaultVolume?: (v: number) => Promise<void> };
      if (typeof ttsAny.setDefaultVolume === 'function') {
        void ttsAny.setDefaultVolume(Math.max(0.2, Math.min(1.0, volume)));
      }
    } catch {
      // ignore
    }
  }

  public stopSpeaking(): void {
    this.performStopSpeaking();
    this.arbiter.flush();
    if (this.state === 'SPEAKING') {
      this.setState('IDLE');
    }
  }

  public runTranscript(transcript: string, lang: string = 'en-IN'): Promise<void> {
    if (this.state === 'IDLE') {
      this.setState('PROCESSING');
    }
    return this.handleTranscript(transcript, lang);
  }

  private notifyDiagnosticError(detail: string): void {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      for (const l of this.listeners) {
        l.onDiagnosticError?.(detail);
      }
    }
  }

  private handleWatchdogTimeout(): void {
    if (this.ttsActiveUtterance && this.state === 'SPEAKING') {
      this.resetWatchdog('tts_active', this.activeUtteranceTimeoutMs);
      return;
    }
    this.clearListenTimers();
    this.clearTtsFallbackTimer();
    this.lastPartialTranscript = '';
    this.pendingChunks = [];
    this.performStopSpeaking();
    this.arbiter.flush();
    this.logEvent('WATCHDOG_TIMEOUT -> IDLE');
    this.setState('IDLE');
    this.speechCancelled = false;
    this.arbiter.enqueue({
      text: 'Something took too long. Ready.',
      priority: 'HIGH',
    });
  }

  private setState(newState: VoiceState): void {
    if (this.state !== newState) {
      this.logEvent(`STATE ${this.state} -> ${newState}`);
    }
    this.state = newState;

    if (newState === 'IDLE') {
      this.watchdog.cancel();
      this.notifyTtsIdleWaiters();
      if (this.wakeHazardRelistenPending) {
        this.wakeHazardRelistenPending = false;
        this.wakeService.enterCommandListening();
        void this.startListening({ fromWake: true, maxMs: 5000 });
      } else if (this.pendingResumeAfterSpeech) {
        this.pendingResumeAfterSpeech = false;
        this.resumePausedContext('setting');
      } else if (!this.wakeListenActive && !this.suppressWakeRestart) {
        this.wakeCommandActive = false;
        void this.wakeService.restartAfterCommandStt();
      }
    } else {
      this.watchdog.kick();
    }

    for (const l of this.listeners) {
      l.onStateChange(newState);
    }
  }

  private performSpeak(msg: SpeechMessage): void {
    this.activeUtteranceTimeoutMs = Math.max(10000, msg.text.length * 120 + 5000);
    this.wakeService.notifyTtsEdge();
    this.wakeService.notifyTtsText(msg.text);
    // Only stop the wake engine while TTS is active if the kill switch is OFF.
    // Default is ON (keep running so "Hey Netra" works while Netra speaks).
    if (!getAppSettings().listenWhileSpeaking) {
      void this.wakeService.stopForTts();
    }
    this.setState('SPEAKING');
    this.logEvent(`SPEAK (${msg.lang ?? 'en-IN'}): "${msg.text}"`);

    for (const l of this.listeners) {
      l.onSpeech?.(msg.text);
    }

    void this.speakWithTts(msg.text, msg.lang ?? 'en-IN', msg.rate);
  }

  private async speakWithTts(
    text: string,
    lang: string = 'en-IN',
    rate: number = 0.5
  ): Promise<void> {
    this.clearTtsFallbackTimer();

    try {
      if (this.speechCancelled) {
        this.logEvent('SPEAK_ABORTED_BEFORE_TTS');
        return;
      }
      if (!this.ttsInitialized) {
        await withTimeout(Tts.getInitStatus(), AWAIT_TIMEOUT_MS, 'Tts.getInitStatus');
        await withTimeout(Tts.setDefaultLanguage(lang), AWAIT_TIMEOUT_MS, 'Tts.setDefaultLanguage');
        this.currentTtsLang = lang;
        this.ttsInitialized = true;
      } else if (this.currentTtsLang !== lang) {
        await withTimeout(Tts.setDefaultLanguage(lang), AWAIT_TIMEOUT_MS, 'Tts.setDefaultLanguage');
        this.currentTtsLang = lang;
      }
      if (this.currentTtsRate !== rate && typeof Tts.setDefaultRate === 'function') {
        await withTimeout(Tts.setDefaultRate(rate, true), AWAIT_TIMEOUT_MS, 'Tts.setDefaultRate');
        this.currentTtsRate = rate;
      }
      if (this.speechCancelled) {
        this.logEvent('SPEAK_ABORTED_AFTER_AWAIT');
        return;
      }

      const wordCount = Math.max(1, text.trim().split(/\s+/).length);
      const estimatedSpeechMs = Math.max(500, wordCount * 350);
      const fallbackMs = estimatedSpeechMs + TTS_FALLBACK_BUFFER_MS;

      this.ttsFallbackTimer = setTimeout(() => {
        if (this.state === 'SPEAKING') {
          this.logEvent(`TTS_FALLBACK_2S (${fallbackMs}ms)`);
          this.onTtsFinished('fallback');
        }
      }, fallbackMs);

      Tts.speak(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'tts failed';
      this.logEvent(`TTS_SPEAK_ERR: ${msg}`);
      this.onTtsFinished();
    }
  }

  private performStopSpeaking(): void {
    this.ttsActiveUtterance = false;
    this.clearTtsFallbackTimer();
    this.logEvent('CALL tts.stop()');
    try {
      void Tts.stop();
    } catch {
      // ignore
    }
  }

  private clearListenTimers(): void {
    if (this.listenTimer) {
      clearTimeout(this.listenTimer);
      this.listenTimer = null;
    }
    if (this.sttReadyTimer) {
      clearTimeout(this.sttReadyTimer);
      this.sttReadyTimer = null;
    }
    if (this.sttRecoverTimer) {
      clearTimeout(this.sttRecoverTimer);
      this.sttRecoverTimer = null;
    }
    if (this.sttPostRecoverTimer) {
      clearTimeout(this.sttPostRecoverTimer);
      this.sttPostRecoverTimer = null;
    }
    if (this.postStopTimer) {
      clearTimeout(this.postStopTimer);
      this.postStopTimer = null;
    }
    if (this.instantRetryTimer) {
      clearTimeout(this.instantRetryTimer);
      this.instantRetryTimer = null;
    }
    if (this.partialStableTimer) {
      clearTimeout(this.partialStableTimer);
      this.partialStableTimer = null;
    }
  }

  private clearTtsFallbackTimer(): void {
    if (this.ttsFallbackTimer) {
      clearTimeout(this.ttsFallbackTimer);
      this.ttsFallbackTimer = null;
    }
  }

  private logEvent(message: string): void {
    const formatted = `[VC] ${message}`;
    console.log(formatted);
    const entry: VCEvent = {
      id: ++this.eventSeq,
      timestamp: formatTimestamp(),
      message: formatted,
    };
    this.events = [entry, ...this.events].slice(0, MAX_VC_EVENTS);
    const snapshot = this.getEvents();
    for (const l of this.listeners) {
      l.onEventsChange?.(snapshot);
    }
  }
}
