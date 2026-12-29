import { Linking, NativeModules, PermissionsAndroid, Platform, Vibration } from 'react-native';
import Geolocation from 'react-native-geolocation-service';
import { getAppSettings } from './AppSettings';

export interface SosDeps {
  speak: (text: string, priority?: 'CRITICAL' | 'HIGH' | 'NORMAL') => void;
  vibrate?: (ms: number) => void;
  getLocation?: () => Promise<{ lat: number; lon: number; isFallback: boolean } | null>;
  sendSms?: (phone: string, body: string) => Promise<boolean>;
  openSmsComposer?: (phone: string, body: string) => Promise<void>;
  openDialer?: (phone: string) => Promise<void>;
}

let lastKnownCoords: { lat: number; lon: number } | null = null;

export function updateLastKnownLocation(lat: number, lon: number): void {
  lastKnownCoords = { lat, lon };
}

async function defaultGetLocation(): Promise<{ lat: number; lon: number; isFallback: boolean } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(lastKnownCoords ? { ...lastKnownCoords, isFallback: true } : null);
    }, 3500);

    try {
      Geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          lastKnownCoords = coords;
          resolve({ ...coords, isFallback: false });
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(lastKnownCoords ? { ...lastKnownCoords, isFallback: true } : null);
        },
        { enableHighAccuracy: true, timeout: 3000, maximumAge: 10000 }
      );
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(lastKnownCoords ? { ...lastKnownCoords, isFallback: true } : null);
      }
    }
  });
}

async function defaultSendSms(phone: string, body: string): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    const granted = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.SEND_SMS
    );
    if (!granted) {
      const req = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.SEND_SMS
      );
      if (req !== PermissionsAndroid.RESULTS.GRANTED) {
        return false;
      }
    }
    const smsMod = NativeModules.SmsModule as
      | { sendSms?: (to: string, msg: string) => Promise<boolean> }
      | undefined;
    if (smsMod?.sendSms) {
      return Boolean(await smsMod.sendSms(phone, body));
    }
    return false;
  } catch {
    return false;
  }
}

async function defaultOpenSmsComposer(phone: string, body: string): Promise<void> {
  const sep = Platform.OS === 'ios' ? '&' : '?';
  const url = `sms:${phone}${sep}body=${encodeURIComponent(body)}`;
  await Linking.openURL(url);
}

async function defaultOpenDialer(phone: string): Promise<void> {
  await Linking.openURL(`tel:${phone}`);
}

export type SosCountdownListener = (secondsLeft: number | null) => void;

export class SosController {
  private timer: NodeJS.Timeout | null = null;
  private secondsLeft: number | null = null;
  private listeners = new Set<SosCountdownListener>();
  private deps: SosDeps;

  constructor(deps: SosDeps) {
    this.deps = deps;
  }

  public isCountingDown(): boolean {
    return this.secondsLeft !== null;
  }

  public subscribe(listener: SosCountdownListener): () => void {
    this.listeners.add(listener);
    listener(this.secondsLeft);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) {
      l(this.secondsLeft);
    }
  }

  public cancel(reason: string = 'user_cancel'): boolean {
    if (this.secondsLeft === null && !this.timer) {
      return false;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.secondsLeft = null;
    this.notify();
    console.log(`[SOS] CANCELLED reason=${reason}`);
    console.log(`[REL] FEATURE_OK name=sos reason=${reason}`);
    this.deps.speak('Emergency alert cancelled.', 'HIGH');
    return true;
  }

  public startCountdown(): boolean {
    const { sosContact } = getAppSettings();
    if (!sosContact || !sosContact.phone.trim()) {
      console.log('[SOS] FAILED reason=no_contact');
      this.deps.speak('No emergency contact. Say set emergency contact.', 'HIGH');
      return false;
    }
    if (this.secondsLeft !== null) {
      return true;
    }

    this.secondsLeft = 5;
    this.notify();
    console.log('[SOS] COUNTDOWN start=5');
    console.log('[REL] FEATURE_START name=sos');
    this.deps.speak(
      'Sending emergency alert in 5 seconds. Say stop to cancel.',
      'CRITICAL'
    );
    this.pulseVibrate();

    this.timer = setInterval(() => {
      if (this.secondsLeft === null) return;
      const next = this.secondsLeft - 1;
      if (next >= 1) {
        this.secondsLeft = next;
        this.notify();
        this.deps.speak(String(next), 'CRITICAL');
        this.pulseVibrate();
      } else {
        if (this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
        this.secondsLeft = null;
        this.notify();
        void this.dispatchAlert();
      }
    }, 1000);

    return true;
  }

  private pulseVibrate(): void {
    const { vibrationEnabled } = getAppSettings();
    if (!vibrationEnabled) return;
    if (this.deps.vibrate) {
      this.deps.vibrate(180);
    } else {
      Vibration.vibrate(180);
    }
  }

  public async dispatchAlert(): Promise<void> {
    const { sosContact } = getAppSettings();
    if (!sosContact || !sosContact.phone.trim()) {
      console.log('[SOS] FAILED reason=no_contact');
      this.deps.speak('No emergency contact. Say set emergency contact.', 'HIGH');
      return;
    }

    const getLoc = this.deps.getLocation ?? defaultGetLocation;
    const loc = await getLoc();
    if (loc?.isFallback) {
      this.deps.speak('Using last known location.', 'HIGH');
    }

    const body = loc
      ? `Emergency. I need help. My location: https://maps.google.com/?q=${loc.lat.toFixed(6)},${loc.lon.toFixed(6)}`
      : 'Emergency. I need help. Location unavailable.';

    const sendSms = this.deps.sendSms ?? defaultSendSms;
    const sentDirect = await sendSms(sosContact.phone, body).catch(() => false);
    if (sentDirect) {
      console.log('[SOS] SENT method=direct_sms');
      this.deps.speak(`Alert sent to ${sosContact.name}.`, 'CRITICAL');
      return;
    }

    console.log('[SOS] FAILED reason=sms_api_unavailable_opening_composer');
    this.deps.speak(
      `Could not send the alert. Opening messages for ${sosContact.name}. Send the message, or call now.`,
      'CRITICAL'
    );
    const openComposer = this.deps.openSmsComposer ?? defaultOpenSmsComposer;
    try {
      await openComposer(sosContact.phone, body);
    } catch {
      const openDialer = this.deps.openDialer ?? defaultOpenDialer;
      await openDialer(sosContact.phone).catch(() => undefined);
    }
  }
}
