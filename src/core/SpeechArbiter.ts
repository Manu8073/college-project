import { SpeechMessage, SpeechPriority } from './FeatureModule';

const PRIORITY_ORDER: Record<SpeechPriority, number> = {
  NORMAL: 1,
  HIGH: 2,
  CRITICAL: 3,
};

const MAX_QUEUE_SIZE = 2;
const MAX_AGE_MS = 8000; // Drop messages older than 8s

export interface PausedSpeechState {
  currentMessage: SpeechMessage | null;
  queue: SpeechMessage[];
  pausedAt: number;
}

export class SpeechArbiter {
  private queue: SpeechMessage[] = [];
  private currentMessage: SpeechMessage | null = null;
  private onSpeakCallback?: (msg: SpeechMessage) => void;
  private onInterruptCallback?: () => void;

  constructor(handlers?: {
    onSpeak?: (msg: SpeechMessage) => void;
    onInterrupt?: () => void;
  }) {
    this.onSpeakCallback = handlers?.onSpeak;
    this.onInterruptCallback = handlers?.onInterrupt;
  }

  /**
   * Enqueue a new speech message.
   * - Drops expired messages (> 8s old).
   * - High/Critical interrupts currently speaking lower priority.
   * - Enforces max queue size of 2, prioritizing higher priority messages.
   */
  public enqueue(msg: SpeechMessage, now: number = Date.now()): boolean {
    const timestamp = msg.timestamp ?? now;
    const message: SpeechMessage = {
      ...msg,
      timestamp,
      expiresAt: msg.expiresAt ?? (timestamp + MAX_AGE_MS),
    };

    // If already expired, drop immediately
    if (now - timestamp > MAX_AGE_MS || (message.expiresAt && now > message.expiresAt)) {
      return false;
    }

    // Check interruption of currently speaking message
    if (this.currentMessage) {
      const currentPri = PRIORITY_ORDER[this.currentMessage.priority];
      const incomingPri = PRIORITY_ORDER[message.priority];
      const isCriticalGuidance = message.id === '__guidance__' && message.priority === 'CRITICAL';
      const isNonCriticalGuidance = message.id === '__guidance__' && message.priority !== 'CRITICAL';

      if (isCriticalGuidance || (!isNonCriticalGuidance && incomingPri > currentPri)) {
        // Interrupt current speech (for guidance: stop+speak ONLY for CRITICAL)
        this.onInterruptCallback?.();
        this.currentMessage = null;
        this.dispatch(message);
        return true;
      }
    } else {
      // Nothing is speaking right now, dispatch immediately
      this.dispatch(message);
      return true;
    }

    // Clean queue of expired messages
    this.purgeExpired(now);

    // J5: A new guidance sentence REPLACES any queued guidance sentence (queue length max 1)
    if (message.id === '__guidance__') {
      this.queue = this.queue.filter((m) => m.id !== '__guidance__');
      this.queue.push(message);
      return true;
    }

    // If queue is full (max 2), keep only highest priority (and subPriority) messages
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      const score = (m: SpeechMessage) =>
        PRIORITY_ORDER[m.priority] * 100 + (m.subPriority ?? 0);
      let lowestIndex = 0;
      let lowestScore = score(this.queue[0]);

      for (let i = 1; i < this.queue.length; i++) {
        const s = score(this.queue[i]);
        if (s < lowestScore) {
          lowestScore = s;
          lowestIndex = i;
        }
      }

      if (score(message) > lowestScore) {
        // Replace lowest with incoming
        this.queue.splice(lowestIndex, 1);
        this.queue.push(message);
      } else {
        // Drop incoming if queue is full of equal or higher priority
        return false;
      }
    } else {
      this.queue.push(message);
    }

    // Sort queue by priority descending, then subPriority descending (e.g. person/animal before chair/table)
    this.queue.sort((a, b) => {
      const priDiff = PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority];
      if (priDiff !== 0) return priDiff;
      return (b.subPriority ?? 0) - (a.subPriority ?? 0);
    });
    return true;
  }

  /**
   * Called when current speech finishes, to pop and speak the next valid message.
   */
  public onSpeechEnd(now: number = Date.now()): SpeechMessage | null {
    this.currentMessage = null;
    this.purgeExpired(now);

    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      const ageOk = now - (next.timestamp ?? now) <= MAX_AGE_MS;
      const expiryOk = !next.expiresAt || now <= next.expiresAt;
      if (ageOk && expiryOk) {
        this.dispatch(next);
        return next;
      }
    }

    return null;
  }

  /**
   * Flush all messages (e.g. on state reset to IDLE).
   */
  public flush(): void {
    this.queue = [];
    this.currentMessage = null;
  }

  /**
   * Pause active speech and queue without losing them.
   */
  public pause(now: number = Date.now()): PausedSpeechState | null {
    if (!this.currentMessage && this.queue.length === 0) {
      return null;
    }
    const snapshot: PausedSpeechState = {
      currentMessage: this.currentMessage ? { ...this.currentMessage } : null,
      queue: this.queue.map((m) => ({ ...m })),
      pausedAt: now,
    };
    if (this.currentMessage) {
      this.onInterruptCallback?.();
    }
    this.currentMessage = null;
    this.queue = [];
    return snapshot;
  }

  /**
   * Resume previously paused speech with refreshed timestamps.
   */
  public resume(snapshot: PausedSpeechState, now: number = Date.now()): void {
    const refresh = (m: SpeechMessage): SpeechMessage => ({
      ...m,
      timestamp: now,
      expiresAt: now + MAX_AGE_MS,
    });
    for (const q of snapshot.queue) {
      this.queue.push(refresh(q));
    }
    if (snapshot.currentMessage) {
      this.enqueue(refresh(snapshot.currentMessage), now);
    } else if (this.queue.length > 0 && !this.currentMessage) {
      const next = this.queue.shift()!;
      this.dispatch(next);
    }
  }

  /**
   * Drop queued (not yet speaking) messages matching a predicate (e.g. stale cues).
   */
  public dropQueuedWhere(predicate: (msg: SpeechMessage) => boolean): void {
    this.queue = this.queue.filter((m) => !predicate(m));
  }

  public getCurrentMessage(): SpeechMessage | null {
    return this.currentMessage;
  }

  public getQueue(): SpeechMessage[] {
    return [...this.queue];
  }

  private dispatch(msg: SpeechMessage): void {
    this.currentMessage = msg;
    this.onSpeakCallback?.(msg);
  }

  private purgeExpired(now: number): void {
    this.queue = this.queue.filter(
      (m) => now - (m.timestamp ?? now) <= MAX_AGE_MS && (!m.expiresAt || now <= m.expiresAt)
    );
  }
}
