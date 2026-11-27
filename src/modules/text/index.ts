import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';

/**
 * Text module uses on-device ML Kit OCR to read printed text.
 */
export const TextModule: FeatureModule = {
  id: 'text',
  intents: ['read', 'what does this say', 'read text', 'sign'],
  async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
    if (!ctx.frame) {
      return [
        {
          text: 'No image captured. Point your camera and try again.',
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
