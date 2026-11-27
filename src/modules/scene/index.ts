import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';

/**
 * Scene module uses Gemini Flash ONLY via our backend proxy for open-ended scene questions.
 */
export const SceneModule: FeatureModule = {
  id: 'scene',
  intents: ['describe', 'what is around', 'what do you see', 'scene', 'look'],
  async handle(_ctx: FeatureContext): Promise<SpeechMessage[]> {
    return [
      {
        text: 'Scene analysis ready.',
        priority: 'NORMAL',
      },
    ];
  },
};
