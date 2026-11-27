import {
  ExpoSpeechRecognitionErrorEvent,
  ExpoSpeechRecognitionModule,
  ExpoSpeechRecognitionResultEvent,
} from 'expo-speech-recognition';
import Tts from 'react-native-tts';
import { SpeechArbiter } from './SpeechArbiter';
import { ModuleRegistry } from './ModuleRegistry';
import { Watchdog } from './watchdog';
import { SpeechMessage } from './FeatureModule';
import { cameraService } from './CameraService';
import { playBeepAndHaptic } from '../ui/feedback';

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
  private events: VCEvent[] = [];
  private eventSeq = 0;

  private speechSubscriptions: Array<{ remove?: () => void }> = [];
  private ttsSubscriptions: Array<{ remove?: () => void }> = [];

  constructor(registry: ModuleRegistry) {
    this.registry = registry;

    this.watchdog = new Watchdog(() => {
      this.handleWatchdogTimeout();
    }, 10000);

    this.arbiter = new SpeechArbiter({
      onSpeak: (msg) => this.performSpeak(msg),
      onInterrupt: () => this.performStopSpeaking(),
    });

    this.checkStartupAvailability();
    this.bindSpeechListeners();
    this.bindTtsListeners();
    this.logEvent('INIT');
  }

  public getState(): VoiceState {
    return this.state;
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
        try {
          await this.beepAndWait();
          await this.startListening();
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
        if (this.pendingChunks.length > 0) {
          this.logEvent(`CHUNK_SKIP remaining=${this.pendingChunks.length} reason=tap_during_speaking`);
        }
        this.pendingChunks = [];
        this.performStopSpeaking();
        this.arbiter.flush();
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

  /**
   * Check recognizer availability, request permissions via expo-speech-recognition,
   * and start recognition (lang en-IN, interimResults true, continuous false, max 6s).
   */
  public async startListening(): Promise<void> {
    if (this.state === 'SPEAKING') {
      this.performStopSpeaking();
    }
    this.speechCancelled = false;

    const available = this.checkRecognitionAvailable();
    if (!available) {
      this.logEvent('RECOGNIZER_UNAVAILABLE');
      this.notifyDiagnosticError('Speech recognition is not available on this phone');
      this.speakDirect('Speech recognition is not available on this phone', 'HIGH');
      return;
    }

    const hasPermission = await this.ensureSpeechPermission();
    if (!hasPermission) {
      this.logEvent('PERMISSION_DENIED');
      this.notifyDiagnosticError('PERMISSION_DENIED: Microphone/Speech permission not granted');
      this.speakDirect('Microphone permission is needed', 'HIGH');
      return;
    }

    this.clearListenTimers();
    this.lastPartialTranscript = '';
    this.setState('LISTENING');
    this.logEvent('LISTENING_START (en-IN, max 6s)');

    this.listenTimer = setTimeout(() => {
      void this.handleMaxListenReached();
    }, MAX_LISTEN_MS);

    try {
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
      this.notifyDiagnosticError(`STT_START_ERR: ${msg}`);
      this.speakDirect("I didn't catch that, please try again", 'NORMAL');
    }
  }

  /**
   * Cancel active listening and return to IDLE.
   */
  public async cancelListening(): Promise<void> {
    this.clearListenTimers();
    this.lastPartialTranscript = '';
    this.logEvent('LISTENING_CANCELLED');
    try {
      ExpoSpeechRecognitionModule.abort();
    } catch {
      // Ignore abort errors when resetting
    }
    this.setState('IDLE');
  }

  /**
   * Speech ended or transcript received -> process via ModuleRegistry.
   */
  public async handleTranscript(transcript: string, lang: string = 'en-IN'): Promise<void> {
    if (this.state !== 'LISTENING' && this.state !== 'PROCESSING') return;

    const cleaned = transcript.trim();
    if (!cleaned) {
      this.logEvent('EMPTY_TRANSCRIPT');
      this.notifyDiagnosticError('EMPTY_TRANSCRIPT');
      this.speakDirect("I didn't catch that, please try again", 'NORMAL');
      return;
    }

    this.speechCancelled = false;
    const sessionId = ++this.readingSessionId;
    this.setState('PROCESSING');
    this.logEvent(`PROCESSING: "${cleaned}"`);

    for (const l of this.listeners) {
      l.onTranscript?.(cleaned);
    }

    let spokeViaCue = false;
    const messages = await this.registry.dispatchWithFallback(
      {
        transcript: cleaned,
        lang,
        speakCue: (text, priority, options) => {
          if (this.speechCancelled || sessionId !== this.readingSessionId) {
            this.logEvent(`SPEAK_CUE_SKIP: "${text}" reason=cancelled`);
            return;
          }
          spokeViaCue = true;
          if (priority !== undefined) {
            this.logEvent(`SPEAK_CUE (${priority}): "${text}"`);
            const now = Date.now();
            const expiresAt = priority === 'NORMAL' ? now + 3000 : now + 8000;
            this.arbiter.enqueue({
              text,
              priority,
              subPriority: options?.subPriority,
              rate: options?.rate,
              timestamp: now,
              expiresAt,
            });
          } else {
            this.logEvent(`SPEAK_CUE: "${text}"`);
            try {
              Tts.speak(text);
            } catch {
              // non-fatal cue failure
            }
          }
        },
        logDebug: (msg: string) => {
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            this.logEvent(msg);
          }
        },
      },
      10000
    );

    if (this.speechCancelled || sessionId !== this.readingSessionId) {
      this.logEvent('DISPATCH_DROPPED reason=cancelled');
      return;
    }

    if (messages.length === 0) {
      if (spokeViaCue) {
        this.logEvent('HANDLED_VIA_SPEAK_CUE');
        if (this.state === 'PROCESSING') {
          this.setState('IDLE');
        }
      } else {
        this.totalChunks = 1;
        this.currentChunkIndex = 1;
        this.speakDirect("I'm not sure. Please try again.", 'NORMAL');
      }
    } else {
      this.totalChunks = messages.length;
      this.currentChunkIndex = 1;
      this.pendingChunks = messages.slice(1);
      this.logEvent(`CHUNK_START 1/${this.totalChunks}`);
      this.arbiter.enqueue(messages[0]);
    }
  }

  public onTtsFinished(): void {
    this.clearTtsFallbackTimer();
    if (this.state !== 'SPEAKING') return;

    this.logEvent('TTS_EVENT finish');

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
      this.logEvent(`CHUNK_START ${this.currentChunkIndex}/${this.totalChunks}`);
      this.arbiter.enqueue({ ...nextChunk, timestamp: Date.now() });
    }
    const next = this.arbiter.onSpeechEnd();
    if (!next) {
      this.setState('IDLE');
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
      this.logEvent('STT_EVENT start');
    });

    const subResult = ExpoSpeechRecognitionModule.addListener(
      'result',
      (e: ExpoSpeechRecognitionResultEvent) => {
        const transcript = e.results?.[0]?.transcript ?? '';
        this.logEvent(`STT_EVENT result isFinal=${e.isFinal} "${transcript}"`);
        if (transcript.trim()) {
          this.lastPartialTranscript = transcript;
        }
        if (this.state !== 'LISTENING') return;
        if (e.isFinal) {
          this.clearListenTimers();
          this.lastPartialTranscript = '';
          void this.handleTranscript(transcript, 'en-IN');
        }
      }
    );

    const subError = ExpoSpeechRecognitionModule.addListener(
      'error',
      (e: ExpoSpeechRecognitionErrorEvent) => {
        const detail = `error=${e.error} code=${e.code ?? 'none'} message="${e.message}"`;
        this.logEvent(`STT_EVENT error ${detail}`);
        if (this.state !== 'LISTENING') return;
        this.clearListenTimers();
        this.lastPartialTranscript = '';

        if (e.error === 'aborted') {
          this.setState('IDLE');
          return;
        }

        this.notifyDiagnosticError(`STT [${e.error}/${e.code ?? ''}]: ${e.message}`);
        this.speakDirect("I didn't catch that, please try again", 'NORMAL');
      }
    );

    const subEnd = ExpoSpeechRecognitionModule.addListener('end', () => {
      this.logEvent('STT_EVENT end');
      if (this.state !== 'LISTENING') return;
      this.clearListenTimers();

      if (this.lastPartialTranscript.trim()) {
        const text = this.lastPartialTranscript;
        this.lastPartialTranscript = '';
        void this.handleTranscript(text, 'en-IN');
      } else {
        this.notifyDiagnosticError('STT_END: no speech recognized');
        this.speakDirect("I didn't catch that, please try again", 'NORMAL');
      }
    });

    this.speechSubscriptions.push(subStart, subResult, subError, subEnd);
  }

  private bindTtsListeners(): void {
    const onStart = () => {
      this.logEvent('TTS_EVENT start');
    };
    const onFinish = () => {
      this.onTtsFinished();
    };
    const onError = () => {
      this.logEvent('TTS_EVENT error');
      this.onTtsFinished();
    };
    const onCancel = () => {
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
        } else {
          this.logEvent('STT_NO_RESULT_AFTER_STOP');
          this.notifyDiagnosticError('STT_NO_RESULT_AFTER_STOP (6s)');
          this.speakDirect("I didn't catch that, please try again", 'NORMAL');
        }
      }
    }, POST_STOP_GRACE_MS);
  }

  private speakDirect(text: string, priority: SpeechMessage['priority']): void {
    this.arbiter.enqueue({ text, priority });
  }

  private notifyDiagnosticError(detail: string): void {
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      for (const l of this.listeners) {
        l.onDiagnosticError?.(detail);
      }
    }
  }

  private handleWatchdogTimeout(): void {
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
    } else {
      this.watchdog.kick();
    }

    for (const l of this.listeners) {
      l.onStateChange(newState);
    }
  }

  private performSpeak(msg: SpeechMessage): void {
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

    const wordCount = Math.max(1, text.trim().split(/\s+/).length);
    const estimatedSpeechMs = Math.max(500, wordCount * 350);
    const fallbackMs = estimatedSpeechMs + TTS_FALLBACK_BUFFER_MS;

    this.ttsFallbackTimer = setTimeout(() => {
      if (this.state === 'SPEAKING') {
        this.logEvent(`TTS_FALLBACK_2S (${fallbackMs}ms)`);
        this.onTtsFinished();
      }
    }, fallbackMs);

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
      Tts.speak(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'tts failed';
      this.logEvent(`TTS_SPEAK_ERR: ${msg}`);
      this.onTtsFinished();
    }
  }

  private performStopSpeaking(): void {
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
    if (this.postStopTimer) {
      clearTimeout(this.postStopTimer);
      this.postStopTimer = null;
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
