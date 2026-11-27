import TextRecognition, { TextRecognitionScript } from '@react-native-ml-kit/text-recognition';
import { FeatureContext, FeatureModule, SpeechMessage } from '../core/FeatureModule';
import { CameraPermissionError, CameraService, cameraService } from '../core/CameraService';

const OCR_TIMEOUT_MS = 5000;
const CHUNK_SIZE = 200;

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

/**
 * Detect dominant script (Devanagari -> 'hi-IN', Latin -> 'en-IN').
 */
export function detectScriptLanguage(text: string): 'hi-IN' | 'en-IN' {
  const devanagariMatches = text.match(/[\u0900-\u097F]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  return devanagariMatches.length > latinMatches.length ? 'hi-IN' : 'en-IN';
}

/**
 * Return true if OCR output is mostly noise / garbage symbols.
 */
export function isNoiseText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const meaningful = trimmed.match(/[\p{L}\p{N}]/gu) ?? [];
  if (meaningful.length < 2) return true;
  const ratio = meaningful.length / trimmed.replace(/\s+/g, '').length;
  return ratio < 0.4;
}

/**
 * Split text into ~200-character chunks at word boundaries so "stop" can interrupt cleanly.
 */
export function chunkText(text: string, maxLen: number = CHUNK_SIZE): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const words = cleaned.split(' ');
  const chunks: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxLen) {
        chunks.push(word.slice(i, i + maxLen));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxLen) {
      current = candidate;
    } else {
      chunks.push(current);
      current = word;
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks;
}

export function createReadTextModule(cam: CameraService = cameraService): FeatureModule {
  return {
    id: 'text',
    intents: ['read_text', 'read', 'what does it say', 'read text'],
    async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
      try {
        ctx.speakCue?.('Hold the phone steady');

        const frame = ctx.frame ?? (await cam.capturePhoto());

        // Run ML Kit OCR for Latin and Devanagari (ML Kit does not support Kannada)
        const [latinRes, devanagariRes] = await Promise.all([
          withTimeout(
            TextRecognition.recognize(frame.uri, TextRecognitionScript.LATIN),
            OCR_TIMEOUT_MS,
            'OCR Latin'
          ).catch(() => ({ text: '', blocks: [] })),
          withTimeout(
            TextRecognition.recognize(frame.uri, TextRecognitionScript.DEVANAGARI),
            OCR_TIMEOUT_MS,
            'OCR Devanagari'
          ).catch(() => ({ text: '', blocks: [] })),
        ]);

        const latinText = latinRes?.text?.trim() ?? '';
        const devanagariText = devanagariRes?.text?.trim() ?? '';

        // Pick the richer recognition output
        const devChars = (devanagariText.match(/[\u0900-\u097F]/g) ?? []).length;
        const latChars = (latinText.match(/[A-Za-z0-9]/g) ?? []).length;
        const rawText = devChars > latChars ? devanagariText : latinText || devanagariText;

        if (!rawText) {
          // TODO(Phase 6): fallback to Gemini Vision proxy for unsupported scripts (e.g. Kannada)
          return [
            {
              text: "I couldn't find any text. Try moving closer or adding light.",
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        if (isNoiseText(rawText)) {
          // TODO(Phase 6): fallback to Gemini Vision proxy for unsupported scripts (e.g. Kannada) or noisy OCR
          return [
            {
              text: 'Text not recognized',
              priority: 'NORMAL',
              lang: 'en-IN',
            },
          ];
        }

        const detectedLang = detectScriptLanguage(rawText);
        const chunks = chunkText(rawText, CHUNK_SIZE);

        return chunks.map((chunk) => ({
          text: chunk,
          priority: 'NORMAL',
          lang: detectedLang,
        }));
      } catch (err) {
        if (err instanceof CameraPermissionError) {
          return [
            {
              text: 'Camera permission is needed to read text.',
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        }
        return [
          {
            text: "I couldn't find any text. Try moving closer or adding light.",
            priority: 'NORMAL',
            lang: 'en-IN',
          },
        ];
      }
    },
  };
}

export const ReadTextModule: FeatureModule = createReadTextModule(cameraService);
