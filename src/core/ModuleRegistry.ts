import { FeatureModule, FeatureContext, SpeechMessage } from './FeatureModule';
import { INTENT_LABELS, IntentName, matchIntent } from './intentMatcher';
import { cameraService } from './CameraService';

const INTENT_TO_MODULE: Partial<Record<IntentName, string>> = {
  read_text: 'text',
  check_currency: 'currency',
  detect_objects: 'obstacle',
  describe_scene: 'scene',
  navigate: 'navigation',
  where_am_i: 'navigation',
  time_left: 'navigation',
};

const HELP_TEXT =
  'You can say: read text, check currency, detect objects, describe scene, navigate, where am I, time left, repeat, or stop.';

export class ModuleRegistry {
  private modules: Map<string, FeatureModule> = new Map();
  private lastReplyMessages: SpeechMessage[] = [];

  public register(module: FeatureModule): void {
    this.modules.set(module.id, module);
  }

  public get(id: string): FeatureModule | undefined {
    return this.modules.get(id);
  }

  public getAll(): FeatureModule[] {
    return Array.from(this.modules.values());
  }

  public getLastReply(): string | null {
    if (this.lastReplyMessages.length === 0) return null;
    return this.lastReplyMessages.map((m) => m.text).join(' ');
  }

  /**
   * Match user transcript to a registered FeatureModule using intentMatcher.
   * Falls back to 'scene' on low confidence, or 'echo' if real modules aren't registered yet.
   */
  public resolve(transcript: string): FeatureModule | null {
    const cleaned = transcript.trim();
    if (!cleaned) return null;

    const match = matchIntent(cleaned);
    if (match.intent && match.confidence >= 0.7) {
      const targetId = INTENT_TO_MODULE[match.intent];
      if (targetId && this.modules.has(targetId)) {
        return this.modules.get(targetId)!;
      }
    }

    if (match.confidence < 0.4 || !match.intent) {
      if (this.modules.has('scene')) {
        return this.modules.get('scene')!;
      }
    }

    return this.modules.get('echo') ?? null;
  }

  /**
   * Route context using local intentMatcher with built-in handlers (repeat, help, stop),
   * clarification for medium confidence (0.4..0.7), scene/echo fallback for < 0.4,
   * and timeout + error fallback guarantees.
   */
  public async dispatchWithFallback(
    ctx: FeatureContext,
    timeoutMs: number = 8000
  ): Promise<SpeechMessage[]> {
    const match = matchIntent(ctx.transcript);

    // 1. Built-in handlers when confident
    if (match.intent && match.confidence >= 0.7) {
      if (match.intent === 'repeat') {
        if (this.lastReplyMessages.length === 0) {
          return [{ text: 'Nothing to repeat yet.', priority: 'NORMAL' }];
        }
        return this.lastReplyMessages.map((m) => ({ ...m, timestamp: Date.now() }));
      }
      if (match.intent === 'help') {
        const reply: SpeechMessage[] = [{ text: HELP_TEXT, priority: 'NORMAL' }];
        this.lastReplyMessages = reply;
        return reply;
      }
      if (match.intent === 'stop') {
        cameraService.release();
        const reply: SpeechMessage[] = [{ text: 'Stopped.', priority: 'HIGH' }];
        this.lastReplyMessages = reply;
        return reply;
      }
    }

    // 2. Ambiguous / medium confidence (0.4 <= confidence < 0.7) -> ask clarification
    if (match.confidence >= 0.4 && match.confidence < 0.7 && match.candidates && match.candidates.length >= 2) {
      const label1 = INTENT_LABELS[match.candidates[0].intent];
      const label2 = INTENT_LABELS[match.candidates[1].intent];
      const reply: SpeechMessage[] = [
        {
          text: `Did you want ${label1} or ${label2}?`,
          priority: 'NORMAL',
        },
      ];
      this.lastReplyMessages = reply;
      return reply;
    }

    // 3. Determine target module
    let targetModule: FeatureModule | undefined;
    if (match.intent && match.confidence >= 0.7) {
      const targetId = INTENT_TO_MODULE[match.intent];
      if (targetId) {
        targetModule = this.modules.get(targetId);
      }
    } else {
      // Below 0.4 or no match -> route to scene module (Gemini later)
      targetModule = this.modules.get('scene');
    }

    // Keep echo module as the fallback until real modules exist
    if (!targetModule) {
      targetModule = this.modules.get('echo');
    }

    if (!targetModule) {
      const fallbackReply: SpeechMessage[] = [
        {
          text: "I'm not sure. Please try again.",
          priority: 'NORMAL',
        },
      ];
      this.lastReplyMessages = fallbackReply;
      return fallbackReply;
    }

    const timeoutFallback: SpeechMessage[] = [
      {
        text: 'Request timed out. Please try again.',
        priority: 'NORMAL',
      },
    ];

    let timerId: NodeJS.Timeout | undefined;
    const timer = new Promise<SpeechMessage[]>((resolve) => {
      timerId = setTimeout(() => resolve(timeoutFallback), timeoutMs);
    });

    try {
      const result = await Promise.race([targetModule.handle(ctx), timer]);
      if (result.length > 0) {
        this.lastReplyMessages = result;
      }
      return result;
    } catch {
      const errReply: SpeechMessage[] = [
        {
          text: 'An error occurred. Please try again.',
          priority: 'NORMAL',
        },
      ];
      this.lastReplyMessages = errReply;
      return errReply;
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }
}
