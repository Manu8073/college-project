import TextRecognition, {
  TextRecognitionResult,
  TextRecognitionScript,
} from '@react-native-ml-kit/text-recognition';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import {
  CameraCaptureError,
  CameraPermissionError,
  CameraService,
  cameraService,
} from '../core/CameraService';
import {
  FeatureContext,
  FeatureModule,
  getReadCursor,
  ModulePauseToken,
  setReadCursor,
  SpeechMessage,
} from '../core/FeatureModule';
import { adjustSpeechRate, getAppSettings } from '../core/AppSettings';

const OCR_TIMEOUT_MS = 5000;
const CHUNK_SIZE = 200;
const OCR_MAX_EDGE_PX = 1800;

export const UNCLEAR_OCR_MESSAGE =
  "I couldn't read that clearly. Hold the paper flat, about 25 centimetres away, with good light, and try again.";

export type OcrFailureReason = 'blur' | 'few_chars' | 'dark';

export interface OcrFailureFeedback {
  reason: OcrFailureReason;
  message: string;
}

export function classifyOcrFailure(
  blocks: number,
  charCount: number,
  isDark: boolean = false
): OcrFailureFeedback {
  if (isDark) {
    return { reason: 'dark', message: 'Add more light.' };
  }
  if (charCount < 10) {
    return { reason: 'few_chars', message: 'Move the phone closer.' };
  }
  if (blocks <= 1) {
    return { reason: 'blur', message: 'Hold the phone steady.' };
  }
  return { reason: 'blur', message: 'Hold the phone steady.' };
}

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

export interface OcrQualityResult {
  passed: boolean;
  score: number;
  reason: string;
  dominantScript: 'Latin' | 'Devanagari' | 'Kannada' | 'Other';
}

/**
 * Evaluate OCR text quality: rejects symbol noise, mixed-script hallucinations,
 * and too-short fragments before speaking.
 */
export function evaluateOcrQuality(text: string): OcrQualityResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { passed: false, score: 0, reason: 'empty', dominantScript: 'Other' };
  }

  const nonSpace = trimmed.replace(/\s+/g, '');
  const latinCount = (trimmed.match(/[A-Za-z]/g) ?? []).length;
  const devCount = (trimmed.match(/[\u0900-\u097F]/g) ?? []).length;
  const knCount = (trimmed.match(/[\u0C80-\u0CFF]/g) ?? []).length;
  const digitCount = (trimmed.match(/[0-9]/g) ?? []).length;
  const allLetterLike = (trimmed.match(/[\p{L}\p{M}]/gu) ?? []).length;
  const otherLetters = Math.max(0, allLetterLike - latinCount - devCount - knCount);
  const allLetters = latinCount + devCount + knCount + otherLetters;

  const meaningfulCount = allLetters + digitCount;
  if (allLetters < 4) {
    return { passed: false, score: 0, reason: 'too_short', dominantScript: 'Other' };
  }

  let dominantScript: OcrQualityResult['dominantScript'] = 'Latin';
  let dominantCount = latinCount;
  if (devCount > dominantCount) {
    dominantScript = 'Devanagari';
    dominantCount = devCount;
  }
  if (knCount > dominantCount) {
    dominantScript = 'Kannada';
    dominantCount = knCount;
  }
  if (otherLetters > dominantCount) {
    dominantScript = 'Other';
    dominantCount = otherLetters;
  }

  const scriptShare = allLetters > 0 ? dominantCount / allLetters : 0;
  const meaningfulShare = nonSpace.length > 0 ? meaningfulCount / nonSpace.length : 0;

  // Valid word share: tokens that are clean words in the dominant script
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  let validWordChars = 0;
  let totalWordChars = 0;
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^[.,!?;:'"()-]+|[.,!?;:'"()-]+$/g, '');
    if (!tok) continue;
    totalWordChars += tok.length;
    const isValidLatin =
      dominantScript === 'Latin' &&
      (/^[A-Za-z]{2,}$/.test(tok) || /^(a|I|[0-9]+)$/.test(tok));
    const isValidDev =
      dominantScript === 'Devanagari' && /^[\u0900-\u097F\u0966-\u096F0-9]+$/.test(tok);
    const isValidKn =
      dominantScript === 'Kannada' && /^[\u0C80-\u0CFF\u0CE6-\u0CEF0-9]+$/.test(tok);
    if (isValidLatin || isValidDev || isValidKn) {
      validWordChars += tok.length;
    }
  }
  const validWordShare = totalWordChars > 0 ? validWordChars / totalWordChars : 0;

  if (dominantScript === 'Other') {
    return { passed: false, score: 0, reason: 'unsupported_script', dominantScript };
  }
  if (scriptShare < 0.7) {
    return { passed: false, score: scriptShare * 0.4, reason: 'mixed_scripts', dominantScript };
  }
  if (meaningfulShare < 0.6) {
    return { passed: false, score: meaningfulShare * 0.5, reason: 'symbol_noise', dominantScript };
  }
  if (validWordShare < 0.55) {
    return { passed: false, score: validWordShare * 0.6, reason: 'invalid_words', dominantScript };
  }

  const score = scriptShare * 0.35 + meaningfulShare * 0.3 + validWordShare * 0.35;
  return { passed: true, score, reason: 'ok', dominantScript };
}

/**
 * Return true if OCR output is mostly noise / garbage symbols.
 */
export function isNoiseText(text: string): boolean {
  if (!text.trim()) return false;
  return !evaluateOcrQuality(text).passed;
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

async function downscaleForOcr(
  uri: string,
  width: number,
  height: number
): Promise<{ uri: string; width: number; height: number; ms: number }> {
  const t0 = Date.now();
  if (width <= OCR_MAX_EDGE_PX && height <= OCR_MAX_EDGE_PX) {
    return { uri, width, height, ms: 0 };
  }
  try {
    const resizeAction =
      width >= height ? { width: OCR_MAX_EDGE_PX } : { height: OCR_MAX_EDGE_PX };
    const result = await manipulateAsync(uri, [{ resize: resizeAction }], {
      compress: 0.92,
      format: SaveFormat.JPEG,
    });
    return {
      uri: result.uri,
      width: result.width,
      height: result.height,
      ms: Date.now() - t0,
    };
  } catch {
    return { uri, width, height, ms: Date.now() - t0 };
  }
}

let lastReadChunks: SpeechMessage[] = [];

export function splitSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts : [text.trim()].filter(Boolean);
}

export { setReadCursor };

export function getLastReadChunks(): SpeechMessage[] {
  return [...lastReadChunks];
}

export function clearLastReadChunksForTest(): void {
  lastReadChunks = [];
  setReadCursor(0, 0);
}

async function runOcrPass(
  cam: CameraService,
  ctx: FeatureContext
): Promise<{
  winner: { script: TextRecognitionScript; text: string; blocks: number; score: number } | null;
  bestBlocks: number;
  bestChars: number;
}> {
  const frame = ctx.frame ?? (await cam.capturePhoto());
  const scaled = await downscaleForOcr(frame.uri, frame.width, frame.height);
  console.log(
    `[OCR] RESIZE orig=${frame.width}x${frame.height} scaled=${scaled.width}x${scaled.height} ms=${scaled.ms}`
  );

  const expectedOrder: TextRecognitionScript[] =
    ctx.lang === 'hi-IN'
      ? [TextRecognitionScript.DEVANAGARI, TextRecognitionScript.LATIN]
      : [TextRecognitionScript.LATIN, TextRecognitionScript.DEVANAGARI];

  if (ctx.lang === 'kn-IN') {
    console.log('[OCR] script=Kannada supported=false fallback=Latin/Devanagari');
  }

  let bestBlocks = 0;
  let bestChars = 0;
  const passed: Array<{ script: TextRecognitionScript; text: string; blocks: number; score: number }> = [];

  for (const script of expectedOrder) {
    const t0 = Date.now();
    const res: TextRecognitionResult = await withTimeout(
      TextRecognition.recognize(scaled.uri, script),
      OCR_TIMEOUT_MS,
      `OCR ${script}`
    ).catch(() => ({ text: '', blocks: [] }));
    const ocrMs = Date.now() - t0;
    const text = res?.text?.trim() ?? '';
    const blocks = Array.isArray(res?.blocks) ? res.blocks.length : 0;
    const quality = evaluateOcrQuality(text);

    bestBlocks = Math.max(bestBlocks, blocks);
    bestChars = Math.max(bestChars, text.length);

    console.log(
      `[OCR] script=${script} blocks=${blocks} chars=${text.length} conf=n/a ms=${ocrMs} pass=${quality.passed} reason=${quality.reason} score=${quality.score.toFixed(2)}`
    );

    if (quality.passed && quality.score >= 0.6) {
      passed.push({ script, text, blocks, score: quality.score });
      break;
    }
  }

  const winner =
    passed.length > 0 ? passed.sort((a, b) => b.score - a.score)[0] : null;
  return { winner, bestBlocks, bestChars };
}

export function createReadTextModule(cam: CameraService = cameraService): FeatureModule {
  let takingPhoto = false;

  return {
    id: 'text',
    intents: [
      'read_text',
      'read',
      'what does it say',
      'read text',
      'read again',
      'read slower',
      'read faster',
      'stop reading',
      'repeat',
    ],
    isTakingPhoto(): boolean {
      return takingPhoto;
    },
    pause(): ModulePauseToken | null {
      if (lastReadChunks.length === 0) return null;
      const cur = getReadCursor();
      return {
        moduleId: 'text',
        pausedAt: Date.now(),
        position: `chunk=${cur.chunkIndex},sentence=${cur.sentenceIndex}`,
        data: {
          chunkIndex: cur.chunkIndex,
          sentenceIndex: cur.sentenceIndex,
          chunks: [...lastReadChunks],
        },
      };
    },
    resume(token: ModulePauseToken): SpeechMessage[] {
      const data = token.data as
        | { chunkIndex: number; sentenceIndex: number; chunks: SpeechMessage[] }
        | undefined;
      if (!data || !Array.isArray(data.chunks) || data.chunks.length === 0) {
        return [];
      }
      const cIdx = Math.min(Math.max(0, data.chunkIndex), data.chunks.length - 1);
      const currentChunk = data.chunks[cIdx];
      const sentences = splitSentences(currentChunk.text);
      const sIdx = Math.min(Math.max(0, data.sentenceIndex), Math.max(0, sentences.length - 1));
      const resumedText = sentences.slice(sIdx).join(' ');
      const rate = 0.5 * getAppSettings().speechRateMultiplier;
      const out: SpeechMessage[] = [];
      if (resumedText) {
        out.push({ ...currentChunk, text: resumedText, rate });
      }
      for (let i = cIdx + 1; i < data.chunks.length; i++) {
        out.push({ ...data.chunks[i], rate });
      }
      return out;
    },
    async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
      const lower = ctx.transcript.toLowerCase().trim();

      if (/\bread slower\b/.test(lower)) {
        const next = adjustSpeechRate('slower');
        console.log(`[SET] readRate=${next.speechRateMultiplier.toFixed(2)}`);
        return [{ text: 'Reading slower.', priority: 'NORMAL', lang: 'en-IN' }];
      }
      if (/\bread faster\b/.test(lower)) {
        const next = adjustSpeechRate('faster');
        console.log(`[SET] readRate=${next.speechRateMultiplier.toFixed(2)}`);
        return [{ text: 'Reading faster.', priority: 'NORMAL', lang: 'en-IN' }];
      }
      if (/\bstop reading\b/.test(lower)) {
        return [{ text: 'Stopped reading.', priority: 'HIGH', lang: 'en-IN' }];
      }
      if (/\brepeat\b/.test(lower) && !/\bread\b/.test(lower)) {
        if (lastReadChunks.length > 0) {
          const rate = 0.5 * getAppSettings().speechRateMultiplier;
          return lastReadChunks.map((c) => ({ ...c, rate }));
        }
        return [{ text: 'Nothing to repeat yet. Say read text.', priority: 'NORMAL', lang: 'en-IN' }];
      }

      try {
        ctx.speakCue?.('Hold the phone steady', 'NORMAL');

        takingPhoto = !ctx.frame;
        let pass: Awaited<ReturnType<typeof runOcrPass>>;
        try {
          pass = await runOcrPass(cam, ctx);
        } finally {
          takingPhoto = false;
        }
        if (!pass.winner) {
          const feedback = classifyOcrFailure(pass.bestBlocks, pass.bestChars, false);
          console.log(`[OCR] FEEDBACK reason=${feedback.reason}`);

          // Auto-retry once after 2s with a fresh photo (only for live camera, not static ctx.frame)
          if (!ctx.frame) {
            ctx.speakCue?.(feedback.message, 'NORMAL');
            await new Promise<void>((resolve) => setTimeout(resolve, 2000));
            console.log('[OCR] RETRY 1');
            pass = await runOcrPass(cam, ctx);
          }

          if (!pass.winner) {
            const finalFb = classifyOcrFailure(pass.bestBlocks, pass.bestChars, false);
            console.log(`[OCR] WINNER=none reason=${finalFb.reason}`);
            return [
              {
                text: `${finalFb.message} Say read again.`,
                priority: 'NORMAL',
                lang: 'en-IN',
              },
            ];
          }
        }

        console.log(
          `[OCR] WINNER script=${pass.winner.script} score=${pass.winner.score.toFixed(2)}`
        );

        const detectedLang = detectScriptLanguage(pass.winner.text);
        const chunks = chunkText(pass.winner.text, CHUNK_SIZE);
        const rate = 0.5 * getAppSettings().speechRateMultiplier;
        setReadCursor(0, 0);
        lastReadChunks = chunks.map((chunk) => ({
          text: chunk,
          priority: 'NORMAL',
          lang: detectedLang,
          rate,
        }));

        return lastReadChunks;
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
