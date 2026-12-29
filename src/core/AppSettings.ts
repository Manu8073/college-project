import { File, Paths } from 'expo-file-system';

export interface SosContact {
  name: string;
  phone: string;
}

export type WakeSensitivity = 'low' | 'medium' | 'high';

export const WAKE_SENSITIVITY_THRESHOLD: Record<WakeSensitivity, number> = {
  low: 0.9,
  medium: 0.7,
  high: 0.5,
};

export interface NetraAppSettings {
  speechRateMultiplier: number; // [0.6, 1.4], default 1.0
  speechVolume: number; // [0.2, 1.0], default 1.0
  vibrationEnabled: boolean;
  sosContact: SosContact | null;
  wakeWordEnabled: boolean;
  wakeWordSensitivity: WakeSensitivity;
  wakeFirstRunShown: boolean;
  firstRunDisclaimerShown: boolean;
  /** Keep wake engine active while Netra is speaking (default ON). Kill switch. */
  listenWhileSpeaking: boolean;
  /** Play a short vibration + tone cue when navigation voice answer mic opens (default ON). */
  navStartCueEnabled: boolean;
  /** Whether the user has consented to online questions (default false). */
  onlineQuestionsEnabled: boolean;
  /** Whether the consent prompt has been shown (even if user said no). */
  onlineQuestionsConsentShown: boolean;
  theme: 'auto' | 'light' | 'dark' | 'hc';
  reduceMotion: boolean;
  navCameraEnabled: boolean;
}

const DEFAULT_SETTINGS: NetraAppSettings = {
  speechRateMultiplier: 1.0,
  speechVolume: 1.0,
  vibrationEnabled: true,
  sosContact: null,
  wakeWordEnabled: false,
  wakeWordSensitivity: 'medium',
  wakeFirstRunShown: false,
  firstRunDisclaimerShown: false,
  listenWhileSpeaking: true,
  navStartCueEnabled: true,
  onlineQuestionsEnabled: false,
  onlineQuestionsConsentShown: false,
  theme: 'auto',
  reduceMotion: false,
  navCameraEnabled: true,
};

const MIN_RATE = 0.6;
const MAX_RATE = 1.4;
const RATE_STEP = 0.15;
const MIN_VOLUME = 0.2;
const MAX_VOLUME = 1.0;
const VOLUME_STEP = 0.1;

let currentSettings: NetraAppSettings = { ...DEFAULT_SETTINGS };

function getSettingsFile(): File | null {
  try {
    if (Paths?.document) {
      return new File(Paths.document, 'netra_settings.json');
    }
  } catch {
    // Jest / non-native fallback
  }
  return null;
}

export function getAppSettings(): NetraAppSettings {
  return { ...currentSettings };
}

export function loadAppSettings(): NetraAppSettings {
  try {
    const file = getSettingsFile();
    if (file && file.exists) {
      const raw = file.textSync();
      const parsed = JSON.parse(raw) as Partial<NetraAppSettings>;
      currentSettings = {
        speechRateMultiplier: clampRate(parsed.speechRateMultiplier ?? 1.0),
        speechVolume: clampVolume(parsed.speechVolume ?? 1.0),
        vibrationEnabled: parsed.vibrationEnabled ?? true,
        sosContact:
          parsed.sosContact && parsed.sosContact.phone
            ? {
                name: String(parsed.sosContact.name || 'Emergency Contact'),
                phone: String(parsed.sosContact.phone),
              }
            : null,
        wakeWordEnabled: parsed.wakeWordEnabled ?? false,
        wakeWordSensitivity:
          parsed.wakeWordSensitivity === 'low' ||
          parsed.wakeWordSensitivity === 'medium' ||
          parsed.wakeWordSensitivity === 'high'
            ? parsed.wakeWordSensitivity
            : 'medium',
        wakeFirstRunShown: parsed.wakeFirstRunShown ?? false,
        firstRunDisclaimerShown: parsed.firstRunDisclaimerShown ?? false,
        listenWhileSpeaking: parsed.listenWhileSpeaking ?? true,
        navStartCueEnabled: parsed.navStartCueEnabled ?? true,
        onlineQuestionsEnabled: parsed.onlineQuestionsEnabled ?? false,
        onlineQuestionsConsentShown: parsed.onlineQuestionsConsentShown ?? false,
        theme: (['auto','light','dark','hc'] as const).includes(parsed.theme as NetraAppSettings['theme'])
          ? (parsed.theme as NetraAppSettings['theme'])
          : 'auto',
        reduceMotion: parsed.reduceMotion ?? false,
        navCameraEnabled: parsed.navCameraEnabled ?? true,
      };
    }
  } catch {
    // Keep defaults on parse/FS error
  }
  return getAppSettings();
}

export function saveAppSettings(patch: Partial<NetraAppSettings>): NetraAppSettings {
  currentSettings = {
    ...currentSettings,
    ...patch,
    speechRateMultiplier: clampRate(
      patch.speechRateMultiplier ?? currentSettings.speechRateMultiplier
    ),
    speechVolume: clampVolume(patch.speechVolume ?? currentSettings.speechVolume),
  };
  try {
    const file = getSettingsFile();
    if (file) {
      file.write(JSON.stringify(currentSettings));
    }
  } catch {
    // Ignore persistence errors in tests
  }
  return getAppSettings();
}

export function resetAppSettingsForTest(): void {
  currentSettings = { ...DEFAULT_SETTINGS };
}

export function clampRate(rate: number): number {
  const clamped = Math.max(MIN_RATE, Math.min(MAX_RATE, rate));
  return Math.round(clamped * 100) / 100;
}

export function clampVolume(vol: number): number {
  const clamped = Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, vol));
  return Math.round(clamped * 100) / 100;
}

export function adjustSpeechRate(direction: 'slower' | 'faster'): NetraAppSettings {
  const delta = direction === 'slower' ? -RATE_STEP : RATE_STEP;
  const next = saveAppSettings({
    speechRateMultiplier: clampRate(currentSettings.speechRateMultiplier + delta),
  });
  console.log(`[SET] speechRate=${next.speechRateMultiplier.toFixed(2)}`);
  return next;
}

export function adjustSpeechVolume(direction: 'louder' | 'softer'): NetraAppSettings {
  const delta = direction === 'louder' ? VOLUME_STEP : -VOLUME_STEP;
  const next = saveAppSettings({
    speechVolume: clampVolume(currentSettings.speechVolume + delta),
  });
  console.log(`[SET] speechVolume=${next.speechVolume.toFixed(2)}`);
  return next;
}

export function setVibrationSetting(enabled: boolean): NetraAppSettings {
  const next = saveAppSettings({ vibrationEnabled: enabled });
  console.log(`[SET] vibration=${next.vibrationEnabled}`);
  return next;
}

export function setSosContact(contact: SosContact | null): NetraAppSettings {
  const next = saveAppSettings({ sosContact: contact });
  console.log(`[SET] sosContact=${contact ? 'saved' : 'cleared'}`);
  return next;
}

export function setWakeWordEnabled(enabled: boolean): NetraAppSettings {
  const next = saveAppSettings({ wakeWordEnabled: enabled });
  console.log(`[SET] wakeWord=${next.wakeWordEnabled}`);
  return next;
}

export function setWakeWordSensitivity(sensitivity: WakeSensitivity): NetraAppSettings {
  const next = saveAppSettings({ wakeWordSensitivity: sensitivity });
  console.log(`[SET] wakeSensitivity=${next.wakeWordSensitivity}`);
  return next;
}

export function markWakeFirstRunShown(): NetraAppSettings {
  return saveAppSettings({ wakeFirstRunShown: true });
}

export function markFirstRunDisclaimerShown(): NetraAppSettings {
  return saveAppSettings({ firstRunDisclaimerShown: true });
}

export function setListenWhileSpeaking(enabled: boolean): NetraAppSettings {
  const next = saveAppSettings({ listenWhileSpeaking: enabled });
  console.log(`[SET] listenWhileSpeaking=${next.listenWhileSpeaking}`);
  return next;
}

export type SettingsVoiceAction =
  | { type: 'speak_slower' }
  | { type: 'speak_faster' }
  | { type: 'speak_louder' }
  | { type: 'speak_softer' }
  | { type: 'stop_vibration' }
  | { type: 'start_vibration' }
  | { type: 'turn_off_wake' }
  | { type: 'turn_on_wake' }
  | { type: 'online_questions_on' }
  | { type: 'online_questions_off' }
  | { type: 'read_settings' }
  | { type: 'open_settings' }
  | { type: 'close_settings' };

export function parseSettingsVoiceCommand(
  raw: string,
  isSettingsOpen: boolean = false
): SettingsVoiceAction | null {
  const lower = raw.toLowerCase().trim();
  // Note: "read slower" / "read faster" belongs to F1 ReadTextModule, not F3 global settings
  if (/\bspeak slower\b/.test(lower)) return { type: 'speak_slower' };
  if (/\bspeak faster\b/.test(lower)) return { type: 'speak_faster' };
  if (/\bspeak louder\b|\bvolume up\b/.test(lower)) return { type: 'speak_louder' };
  if (/\bspeak softer\b|\bvolume down\b/.test(lower)) return { type: 'speak_softer' };
  if (/\bstop vibration\b|\bvibration off\b/.test(lower)) return { type: 'stop_vibration' };
  if (/\bstart vibration\b|\bvibration on\b/.test(lower)) return { type: 'start_vibration' };
  if (/\bturn off (?:hey )?netra\b|\bhey netra off\b|\bdisable wake\b/.test(lower)) {
    return { type: 'turn_off_wake' };
  }
  if (/\bturn on (?:hey )?netra\b|\bhey netra on\b|\benable wake\b/.test(lower)) {
    return { type: 'turn_on_wake' };
  }
  if (/\bonline questions? on\b|\benable online questions?\b/.test(lower)) {
    return { type: 'online_questions_on' };
  }
  if (/\bonline questions? off\b|\bdisable online questions?\b/.test(lower)) {
    return { type: 'online_questions_off' };
  }
  if (/\bwhat are my settings\b/.test(lower)) return { type: 'read_settings' };
  if (/\bclose settings\b/.test(lower) || (isSettingsOpen && /^back$/.test(lower))) {
    return { type: 'close_settings' };
  }
  if (/\bopen settings\b/.test(lower) || (!isSettingsOpen && /\bsettings\b/.test(lower))) {
    return { type: 'open_settings' };
  }
  return null;
}

export function formatSettingsSummary(s: NetraAppSettings = getAppSettings()): string {
  const pctVol = Math.round(s.speechVolume * 100);
  const vib = s.vibrationEnabled ? 'on' : 'off';
  const sos = s.sosContact ? `set to ${s.sosContact.name}` : 'not set';
  const online = s.onlineQuestionsEnabled ? 'on' : 'off';
  return `Speech rate ${s.speechRateMultiplier.toFixed(1)} times, volume ${pctVol} percent, vibration ${vib}, emergency contact ${sos}, online questions ${online}.`;
}

export function setTheme(t: NetraAppSettings['theme']): NetraAppSettings {
  const next = saveAppSettings({ theme: t });
  console.log(`[SET] theme=${next.theme}`);
  return next;
}
export function setReduceMotion(enabled: boolean): NetraAppSettings {
  const next = saveAppSettings({ reduceMotion: enabled });
  console.log(`[SET] reduceMotion=${next.reduceMotion}`);
  return next;
}
export function setNavCameraEnabled(enabled: boolean): NetraAppSettings {
  const next = saveAppSettings({ navCameraEnabled: enabled });
  console.log(`[SET] navCameraEnabled=${next.navCameraEnabled}`);
  return next;
}
