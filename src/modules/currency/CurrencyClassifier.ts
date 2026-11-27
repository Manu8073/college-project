import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as jpeg from 'jpeg-js';
import { loadTensorflowModel, ModelSource, TensorflowModel } from 'react-native-fast-tflite';

export type CurrencyDenomination = '10' | '20' | '50' | '100' | '200' | '500' | '2000';

export const CURRENCY_LABEL_MAP: Record<string, string> = {
  '10': '10',
  '20': '20',
  '50': '50',
  '100': '100',
  '200': '200',
  '500': '500',
  '2000': '2000',
  // Common label aliases (e.g. "500_rupees", "INR_500")
  '10_rupees': '10',
  '20_rupees': '20',
  '50_rupees': '50',
  '100_rupees': '100',
  '200_rupees': '200',
  '500_rupees': '500',
  '2000_rupees': '2000',
  INR_1: '1',
  INR_5: '5',
  INR_10: '10',
  INR_20: '20',
  INR_50: '50',
  INR_100: '100',
  INR_200: '200',
  INR_500: '500',
  INR_1000: '1000',
  INR_2000: '2000',
};

export interface CurrencyTopPrediction {
  label: string;
  confidence: number;
}

export interface CurrencyPrediction {
  label: string;
  confidence: number;
  topK?: CurrencyTopPrediction[];
}

export interface CurrencyClassifier {
  load(): Promise<void>;
  isLoaded(): boolean;
  classify(rgbTensor: Uint8Array | Float32Array): Promise<CurrencyPrediction>;
}

export class ModelLoadError extends Error {
  constructor(message: string = 'Currency model is not available') {
    super(message);
    this.name = 'ModelLoadError';
  }
}

export const MODEL_INPUT_SIZE = 224;

/**
 * Convert raw RGBA pixel buffer (from jpeg-js) to RGB Uint8Array [H*W*3].
 */
export function rgbaToRgbUint8(rgba: Uint8Array, pixelCount: number): Uint8Array {
  const rgb = new Uint8Array(pixelCount * 3);
  for (let i = 0, j = 0; i < pixelCount * 4; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  return rgb;
}

/**
 * Convert raw RGBA pixel buffer (from jpeg-js) to scaled RGB Float32Array [H*W*3].
 */
export function rgbaToRgbFloat32(
  rgba: Uint8Array,
  pixelCount: number,
  scale: number = 1 / 255
): Float32Array {
  const rgb = new Float32Array(pixelCount * 3);
  for (let i = 0, j = 0; i < pixelCount * 4; i += 4, j += 3) {
    rgb[j] = rgba[i] * scale;
    rgb[j + 1] = rgba[i + 1] * scale;
    rgb[j + 2] = rgba[i + 2] * scale;
  }
  return rgb;
}

/**
 * Convert base64 string to Uint8Array without Node Buffer dependency.
 */
function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Resize captured JPEG photo to 224x224 and decode to RGB Uint8Array [224 * 224 * 3].
 */
export async function preprocessFrameToRgb(
  uri: string,
  size: number = MODEL_INPUT_SIZE
): Promise<Uint8Array> {
  const manipulated = await manipulateAsync(
    uri,
    [{ resize: { width: size, height: size } }],
    { format: SaveFormat.JPEG, base64: true }
  );

  if (!manipulated.base64) {
    throw new Error('Failed to encode resized image');
  }

  const jpegBytes = base64ToUint8Array(manipulated.base64);
  const decoded = jpeg.decode(jpegBytes, { useTArray: true, formatAsRGBA: true });
  return rgbaToRgbUint8(decoded.data, decoded.width * decoded.height);
}

/**
 * Resize captured JPEG photo to 224x224 and decode to scaled RGB Float32Array [224 * 224 * 3].
 */
export async function preprocessFrameToFloat32(
  uri: string,
  scale: number = 1 / 255,
  size: number = MODEL_INPUT_SIZE
): Promise<Float32Array> {
  const manipulated = await manipulateAsync(
    uri,
    [{ resize: { width: size, height: size } }],
    { format: SaveFormat.JPEG, base64: true }
  );

  if (!manipulated.base64) {
    throw new Error('Failed to encode resized image');
  }

  const jpegBytes = base64ToUint8Array(manipulated.base64);
  const decoded = jpeg.decode(jpegBytes, { useTArray: true, formatAsRGBA: true });
  return rgbaToRgbFloat32(decoded.data, decoded.width * decoded.height, scale);
}

export function parseLabels(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function getDefaultModelSource(): ModelSource {
  return require('../../../assets/models/currency.tflite') as ModelSource;
}

function getDefaultLabels(): string[] {
  return require('../../../assets/models/currency_labels.json') as string[];
}

/**
 * Real TFLite classifier backed by react-native-fast-tflite.
 * Expects:
 *   - assets/models/currency.tflite (input: [1, 224, 224, 3] float32 [0..1])
 *   - assets/models/currency_labels.txt / currency_labels.json (104 labels)
 */
export class TfliteCurrencyClassifier implements CurrencyClassifier {
  private model: TensorflowModel | null = null;
  private modelSource: ModelSource | null | undefined;
  private labels: string[];

  constructor(
    modelSource: ModelSource | null | undefined = undefined,
    labels: string[] = getDefaultLabels()
  ) {
    this.modelSource = modelSource;
    this.labels = labels;
  }

  public isLoaded(): boolean {
    return this.model !== null;
  }

  public async load(): Promise<void> {
    if (this.model) return;

    if (this.modelSource === null) {
      throw new ModelLoadError(
        'Missing assets/models/currency.tflite. Add currency.tflite and currency_labels.txt.'
      );
    }

    const source = this.modelSource ?? getDefaultModelSource();

    try {
      this.model = await loadTensorflowModel(source, []);
    } catch (err) {
      this.model = null;
      const msg = err instanceof Error ? err.message : 'Model load error';
      throw new ModelLoadError(`Currency model not loaded: ${msg}`);
    }
  }

  public async classify(rgbTensor: Uint8Array | Float32Array): Promise<CurrencyPrediction> {
    if (!this.model) {
      throw new ModelLoadError('Classifier not loaded');
    }

    const inputBuffer = rgbTensor.buffer as ArrayBuffer;
    const outputs = await this.model.run([inputBuffer]);
    if (!outputs || outputs.length === 0) {
      return { label: 'unknown', confidence: 0, topK: [] };
    }

    const outBuf = outputs[0];
    const scores =
      outBuf.byteLength === this.labels.length * 4
        ? new Float32Array(outBuf)
        : new Uint8Array(outBuf);
    if (scores.length === 0) {
      return { label: 'unknown', confidence: 0, topK: [] };
    }

    const ranked: CurrencyTopPrediction[] = [];
    for (let i = 0; i < scores.length; i++) {
      const raw = Number(scores[i]);
      const confidence = raw > 1 ? raw / 255 : raw;
      ranked.push({
        label: this.labels[i] ?? `class_${i}`,
        confidence,
      });
    }
    ranked.sort((a, b) => b.confidence - a.confidence);

    const topK = ranked.slice(0, 3);
    const best = topK[0] ?? { label: 'unknown', confidence: 0 };
    return {
      label: best.label,
      confidence: best.confidence,
      topK,
    };
  }
}

/**
 * Mock classifier for tests and pre-model development.
 */
export class MockCurrencyClassifier implements CurrencyClassifier {
  private loaded = false;
  private fixedPrediction: CurrencyPrediction;

  constructor(fixedPrediction: CurrencyPrediction = { label: '500', confidence: 0.92 }) {
    this.fixedPrediction = fixedPrediction;
  }

  public isLoaded(): boolean {
    return this.loaded;
  }

  public async load(): Promise<void> {
    this.loaded = true;
  }

  public async classify(_rgbTensor: Uint8Array | Float32Array): Promise<CurrencyPrediction> {
    if (!this.loaded) {
      throw new ModelLoadError('Mock classifier not loaded');
    }
    return this.fixedPrediction;
  }
}
