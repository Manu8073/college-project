import {
  FeatureContext,
  FeatureModule,
  ModulePauseToken,
  SpeechMessage,
} from '../core/FeatureModule';
import { GpsLocationService } from './navigation/services/location/GpsLocationService';
import {
  calculatePedestrianRoute,
  searchDestinations,
} from './navigation/services/map/RoutingService';
import { formatDistance } from './navigation/utils/geoUtils';
import { requestNavigationPermissions } from './navigation/utils/permissions';

/**
 * Extract destination query from transcripts like "navigate to Karwar Bus Stand",
 * "take me to Apollo Pharmacy", "directions to railway station", etc.
 */
export function parseNavigateDestination(transcript: string): string | null {
  const cleaned = transcript
    .replace(/[^\w\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const match = cleaned.match(
    /(?:navigate|directions?|take me|route|how to reach|go|way)\s+(?:to|towards)\s+(.+)$/i
  );
  if (match && match[1].trim().length > 0) {
    return match[1].trim();
  }
  if (/^(hubli|hubballi)$/i.test(cleaned)) {
    return cleaned;
  }
  return null;
}

type NavigationLauncher = (destinationQuery: string | null) => void;
let navigationLauncher: NavigationLauncher | null = null;
type NavigationResumeHandler = () => string | null | void;
let navigationResumeHandler: NavigationResumeHandler | null = null;
let navActiveFlag = false;

export function setNavigationLauncher(launcher: NavigationLauncher | null): void {
  navigationLauncher = launcher;
}

export function setNavigationResumeHandler(handler: NavigationResumeHandler | null): void {
  navigationResumeHandler = handler;
}

export function setNavigationActive(active: boolean): void {
  navActiveFlag = active;
}

/**
 * NavigationModule integrates BlindAssistNav into Netra's voice pipeline.
 * All speech goes through SpeechArbiter (via SpeechMessage[] / ctx.speakCue),
 * camera goes through CameraService only, and obstacle alerts come from ObstacleModule.
 */
export const NavigationModule: FeatureModule = {
  id: 'navigation',
  intents: ['navigate', 'directions', 'take me to', 'where is', 'route'],
  pause(): ModulePauseToken | null {
    if (!navActiveFlag) return null;
    return {
      moduleId: 'navigation',
      pausedAt: Date.now(),
      position: 'active_route',
      data: { keepGpsAndCamera: true },
    };
  },
  resume(): SpeechMessage[] {
    if (!navActiveFlag) return [];
    const nextInstruction = navigationResumeHandler?.();
    if (typeof nextInstruction === 'string' && nextInstruction.trim().length > 0) {
      return [
        {
          text: nextInstruction.trim(),
          priority: 'HIGH',
          lang: 'en-IN',
        },
      ];
    }
    return [];
  },
  async handle(ctx: FeatureContext): Promise<SpeechMessage[]> {
    const place = parseNavigateDestination(ctx.transcript);
    console.log('[NAV] OPEN');
    if (place) {
      console.log(`[NAV] DESTINATION query="${place}"`);
    }

    if (navigationLauncher) {
      navigationLauncher(place);
      ctx.speakCue?.(
        place ? `Opening navigation to ${place}.` : 'Opening navigation.',
        'HIGH'
      );
      return [];
    }

    if (!place) {
      return [
        {
          text: 'Navigation is ready. Where would you like to go?',
          priority: 'NORMAL',
          lang: 'en-IN',
        },
      ];
    }

    const perms = await requestNavigationPermissions();
    if (!perms.location) {
      return [
        {
          text: 'Location permission is needed for navigation.',
          priority: 'HIGH',
          lang: 'en-IN',
        },
      ];
    }

    ctx.speakCue?.(`Searching for ${place}.`, 'NORMAL');

    const gps = new GpsLocationService();
    let userLocation = null;
    try {
      userLocation = await gps.getCurrentLocation();
    } catch {
      // Proceed with search even if GPS fix is not immediately available
    }

    try {
      const results = await searchDestinations(place, userLocation);
      if (results.length === 0) {
        return [
          {
            text: `I couldn't find ${place}. Please try another place name.`,
            priority: 'NORMAL',
            lang: 'en-IN',
          },
        ];
      }

      const dest = results[0];
      if (userLocation) {
        try {
          const route = await calculatePedestrianRoute(userLocation, dest);
          const distText = formatDistance(route.totalDistanceMeters);
          const firstStep = route.steps[0]?.instruction;
          const summary = firstStep
            ? `Route to ${dest.name}, ${distText}. ${firstStep}`
            : `Route to ${dest.name}, ${distText}.`;
          return [
            {
              text: summary,
              priority: 'HIGH',
              lang: 'en-IN',
            },
          ];
        } catch {
          // Fall back to destination found message if routing fails
        }
      }

      return [
        {
          text: `Found ${dest.name}. Waiting for GPS fix to start walking directions.`,
          priority: 'NORMAL',
          lang: 'en-IN',
        },
      ];
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Navigation search failed.';
      console.log(`[NAV] ERROR ${msg}`);
      if (/NativeModule|null|undefined|not available/i.test(msg)) {
        return [
          {
            text: 'Navigation is not available',
            priority: 'HIGH',
            lang: 'en-IN',
          },
        ];
      }
      return [
        {
          text: msg,
          priority: 'NORMAL',
          lang: 'en-IN',
        },
      ];
    }
  },
};
