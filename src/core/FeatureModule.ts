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
    options?: { subPriority?: number; rate?: number }
  ) => void;
  logDebug?: (msg: string) => void;
}

export interface FeatureModule {
  id: string;
  intents: string[];
  handle(ctx: FeatureContext): Promise<SpeechMessage[]>;
}
