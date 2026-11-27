import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';

/**
 * Currency module identifies currency notes on-device using TFLite.
 */
export const CurrencyModule: FeatureModule = {
  id: 'currency',
  intents: ['currency', 'money', 'how much', 'note', 'cash'],
  async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
    if (!ctx.frame) {
      return [
        {
          text: 'Please hold the currency note in front of the camera.',
          priority: 'NORMAL',
        },
      ];
    }
    return [
      {
        text: "I'm not sure. Please try again.",
        priority: 'NORMAL',
      },
    ];
  },
};
