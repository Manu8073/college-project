import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';

/**
 * Fallback module for unrecognised commands.
 * Speaks a helpful prompt; keeps the transcript echo only in __DEV__ debug logs.
 */
export const EchoModule: FeatureModule = {
  id: 'echo',
  intents: ['*'],
  async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
    const cleaned = ctx.transcript.trim();
    if (!cleaned) {
      return [
        {
          text: "I didn't catch that, please try again",
          priority: 'NORMAL',
        },
      ];
    }

    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      ctx.logDebug?.(`[ECHO] You said: ${cleaned}`);
    }

    return [
      {
        text: "I didn't understand. You can say detect objects, find an object, read text, or check currency.",
        priority: 'NORMAL',
      },
    ];
  },
};
