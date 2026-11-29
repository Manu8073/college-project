import { TtsService } from './TtsService';

export type SpeechPriority = 'critical' | 'high' | 'normal' | 'low';

interface QueuedUtterance {
  text: string;
  priority: SpeechPriority;
  resolve: () => void;
}

const PRIORITY_WEIGHT: Record<SpeechPriority, number> = {
  critical: 4, // SOS / immediate hazard
  high: 3, // Obstacle warning / off-route
  normal: 2, // Turn-by-turn instruction / destination prompt
  low: 1, // Informational updates
};

/**
 * Central speech queue preventing overlapping announcements across
 * navigation instructions, obstacle warnings, and voice prompts.
 */
type ExternalSpeechHandler = {
  speak: (text: string, priority: SpeechPriority) => Promise<void> | void;
  stop: () => void;
};

class SpeechQueueManagerImpl {
  private queue: QueuedUtterance[] = [];
  private isSpeaking = false;
  private currentPriority: SpeechPriority = 'low';
  private idleWaiters: Array<() => void> = [];
  private externalHandler: ExternalSpeechHandler | null = null;

  setExternalHandler(handler: ExternalSpeechHandler | null): void {
    this.externalHandler = handler;
  }

  async speak(text: string, priority: SpeechPriority = 'normal'): Promise<void> {
    if (this.externalHandler) {
      await this.externalHandler.speak(text, priority);
      return;
    }
    return new Promise(resolve => {
      const item: QueuedUtterance = { text, priority, resolve };

      // Critical or high-priority alerts interrupt lower-priority speech
      if (
        this.isSpeaking &&
        PRIORITY_WEIGHT[priority] > PRIORITY_WEIGHT[this.currentPriority]
      ) {
        this.queue.unshift(item);
        TtsService.stop();
        return;
      }

      // Insert by priority order
      const insertIdx = this.queue.findIndex(
        q => PRIORITY_WEIGHT[q.priority] < PRIORITY_WEIGHT[priority],
      );
      if (insertIdx === -1) {
        this.queue.push(item);
      } else {
        this.queue.splice(insertIdx, 0, item);
      }

      if (!this.isSpeaking) {
        this.processNext();
      }
    });
  }

  async clearAndStop(): Promise<void> {
    if (this.externalHandler) {
      this.externalHandler.stop();
    }
    while (this.queue.length > 0) {
      this.queue.shift()?.resolve();
    }
    await TtsService.stop();
    this.isSpeaking = false;
    this.notifyIdle();
  }

  waitUntilIdle(): Promise<void> {
    if (!this.isSpeaking && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise(resolve => {
      this.idleWaiters.push(resolve);
    });
  }

  private async processNext(): Promise<void> {
    const next = this.queue.shift();
    if (!next) {
      this.isSpeaking = false;
      this.notifyIdle();
      return;
    }

    this.isSpeaking = true;
    this.currentPriority = next.priority;
    await TtsService.speakAndWait(next.text);
    next.resolve();
    await this.processNext();
  }

  private notifyIdle(): void {
    const waiters = this.idleWaiters.splice(0, this.idleWaiters.length);
    waiters.forEach(fn => fn());
  }
}

export const SpeechQueueManager = new SpeechQueueManagerImpl();

