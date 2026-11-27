import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';

/**
 * Navigation module requests directions via Google Routes through our backend proxy.
 */
export const NavigationModule: FeatureModule = {
  id: 'navigation',
  intents: ['navigate', 'directions', 'take me to', 'where is', 'route'],
  async handle(_ctx: FeatureContext): Promise<SpeechMessage[]> {
    return [
      {
        text: 'Navigation is ready. Where would you like to go?',
        priority: 'NORMAL',
      },
    ];
  },
};
