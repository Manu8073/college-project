import { FeatureContext, FeatureModule, SpeechMessage } from '../core/FeatureModule';
import {
  CameraCaptureError,
  CameraPermissionError,
  CameraService,
  cameraService,
} from '../core/CameraService';
import {
  CURRENCY_LABEL_MAP,
  CurrencyClassifier,
  ModelLoadError,
  TfliteCurrencyClassifier,
  preprocessFrameToFloat32,
} from './currency/CurrencyClassifier';

/**
 * Pixel scaling factor for the currency TFLite model (float32 [0, 1] from 0..255 RGB).
 * Single constant so it is easy to flip (e.g. 1 / 127.5 or 1) if the model changes.
 */
export const CURRENCY_PIXEL_SCALE = 1 / 255;

const CLASSIFY_TIMEOUT_MS = 5000;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

export interface CurrencyModuleOptions {
  camera?: CameraService;
  classifier?: CurrencyClassifier;
  preprocess?: (uri: string) => Promise<Uint8Array | Float32Array>;
}

export function createCurrencyModule(options: CurrencyModuleOptions = {}): FeatureModule {
  const cam = options.camera ?? cameraService;
  const classifier = options.classifier ?? new TfliteCurrencyClassifier();
  const preprocess =
    options.preprocess ?? ((uri: string) => preprocessFrameToFloat32(uri, CURRENCY_PIXEL_SCALE));
  let takingPhoto = false;

  return {
    id: 'currency',
    intents: ['check_currency', 'currency', 'money', 'how much', 'note', 'cash'],
    isTakingPhoto(): boolean {
      return takingPhoto;
    },
    async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
      try {
        ctx.speakCue?.('Hold the note flat in front of the camera');

        if (!classifier.isLoaded()) {
          await withTimeout(classifier.load(), CLASSIFY_TIMEOUT_MS, 'currency model load');
        }

        takingPhoto = !ctx.frame;
        let frame;
        try {
          frame = ctx.frame ?? (await cam.capturePhoto());
        } finally {
          takingPhoto = false;
        }
        const rgbTensor = await withTimeout(
          preprocess(frame.uri),
          CLASSIFY_TIMEOUT_MS,
          'currency preprocess'
        );

        const prediction = await withTimeout(
          classifier.classify(rgbTensor),
          CLASSIFY_TIMEOUT_MS,
          'currency classify'
        );

        const top3 =
          prediction.topK && prediction.topK.length > 0
            ? prediction.topK
            : [{ label: prediction.label, confidence: prediction.confidence }];
        const top3Formatted = top3
          .slice(0, 3)
          .map((p) => `${p.label}:${p.confidence.toFixed(3)}`)
          .join(', ');
        ctx.logDebug?.(`CURRENCY_TOP3: ${top3Formatted}`);

        const label = prediction.label.trim();
        const mappedDenom = CURRENCY_LABEL_MAP[label];

        if (prediction.confidence < 0.5) {
          return [
            {
              text: "I couldn't recognize the note. Hold it flat in good light",
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        if (!mappedDenom) {
          return [
            {
              text: "This doesn't look like an Indian rupee note",
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        if (label === 'INR_1000' || mappedDenom === '1000') {
          return [
            {
              text: 'This looks like an old 1000 rupee note, which is no longer valid',
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        if (prediction.confidence >= 0.8) {
          return [
            {
              text: `This is a ${mappedDenom} rupee note`,
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        return [
          {
            text: `I think this is a ${mappedDenom} rupee note. Please try again to confirm`,
            priority: 'NORMAL',
            lang: 'en-IN',
          },
        ];
      } catch (err) {
        if (err instanceof CameraPermissionError) {
          return [
            {
              text: 'Camera permission is needed to check currency.',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }

        if (err instanceof ModelLoadError) {
          return [
            {
              text: 'Currency model is not installed or failed to load.',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }

        if (err instanceof CameraCaptureError) {
          return [
            {
              text: 'The camera could not take a photo',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }

        return [
          {
            text: "I couldn't recognize the note. Hold it flat in good light",
            priority: 'NORMAL',
            lang: 'en-IN',
          },
        ];
      }
    },
  };
}

export const CurrencyModule: FeatureModule = createCurrencyModule();
