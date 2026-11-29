export interface Frame {
  uri: string;
  width: number;
  height: number;
  timestamp: number;
}

export type SpeechPriority = 'CRITICAL' | 'HIGH' | 'NORMAL';

export interface SpeechMessage {
  id?: string;
  text: string;
  priority: SpeechPriority;
  /** Optional tie-breaker within the same priority (higher speaks first). */
  subPriority?: number;
  /** Optional TTS rate override (e.g. 0.56 for faster obstacle alerts). */
  rate?: number;
  lang?: string;
  timestamp?: number;
  expiresAt?: number;
}

export interface FeatureContext {
  transcript: string;
  frame?: Frame;
  lang: string;
  speakCue?: (
    text: string,
    priority?: SpeechPriority,
    options?: { subPriority?: number; rate?: number; id?: string; maxAgeMs?: number }
  ) => void;
  logDebug?: (msg: string) => void;
}

export interface ModulePauseToken {
  moduleId: string;
  pausedAt: number;
  position?: string;
  data?: unknown;
}

export interface FeatureModule {
  id: string;
  intents: string[];
  handle(ctx: FeatureContext): Promise<SpeechMessage[]>;
  pause?(): ModulePauseToken | null;
  resume?(token: ModulePauseToken): Promise<SpeechMessage[] | void> | SpeechMessage[] | void;
  isTakingPhoto?(): boolean;
}

let readCursorState = { chunkIndex: 0, sentenceIndex: 0 };

export function setReadCursor(chunkIndex: number, sentenceIndex: number = 0): void {
  readCursorState = {
    chunkIndex: Math.max(0, chunkIndex),
    sentenceIndex: Math.max(0, sentenceIndex),
  };
}

export function getReadCursor(): { chunkIndex: number; sentenceIndex: number } {
  return { ...readCursorState };
}
