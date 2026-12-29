import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { getAppSettings } from '../../core/AppSettings';
import { cameraService } from '../../core/CameraService';
import { FeatureModule, FeatureContext, SpeechMessage } from '../../core/FeatureModule';
import { askForConsent, handleAskAi } from '../assistant/AskAiModule';

const SCENE_MAX_EDGE_PX = 640;

/**
 * Scene module uses Gemini Flash ONLY via our backend proxy for open-ended camera questions.
 */
export const SceneModule: FeatureModule = {
  id: 'scene',
  intents: [
    'describe',
    'what is this',
    'what is in front of me',
    'what is around',
    'what do you see',
    'scene',
    'look',
  ],
  async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
    const settings = getAppSettings();
    if (!settings.onlineQuestionsEnabled) {
      const granted = await askForConsent();
      if (!granted) {
        return [];
      }
    }

    try {
      const photo = await cameraService.capturePhoto();
      const resizeAction =
        photo.width >= photo.height
          ? { width: SCENE_MAX_EDGE_PX }
          : { height: SCENE_MAX_EDGE_PX };
      const resized = await manipulateAsync(photo.uri, [{ resize: resizeAction }], {
        compress: 0.7,
        format: SaveFormat.JPEG,
        base64: true,
      });

      if (!resized.base64) {
        return [{ text: "I can't answer that right now.", priority: 'NORMAL' }];
      }

      const question = ctx.transcript?.trim() || 'Describe what is in front of me.';
      const answer = await handleAskAi(question, {
        imageBase64: resized.base64,
        lang: ctx.lang,
      });

      if (!answer) return [];
      return [{ text: answer, priority: 'NORMAL' }];
    } catch {
      return [{ text: "I can't answer that right now.", priority: 'NORMAL' }];
    }
  },
};
