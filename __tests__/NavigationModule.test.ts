jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    release: jest.fn(),
    ensurePermission: jest.fn(async () => true),
    capturePhoto: jest.fn(),
  },
}));

import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { NavigationModule, parseNavigateDestination } from '../src/modules/NavigationModule';

jest.mock('../src/modules/navigation/utils/permissions', () => ({
  requestNavigationPermissions: jest.fn(async () => ({
    location: true,
    camera: true,
    microphone: true,
  })),
}));

jest.mock('../src/modules/navigation/services/location/GpsLocationService', () => ({
  GpsLocationService: jest.fn().mockImplementation(() => ({
    getCurrentLocation: jest.fn(async () => ({
      latitude: 14.8136,
      longitude: 74.1297,
      accuracyMeters: 5,
      headingDegrees: 0,
      speedMetersPerSec: 0,
      timestamp: Date.now(),
    })),
  })),
}));

jest.mock('../src/modules/navigation/services/map/RoutingService', () => ({
  searchDestinations: jest.fn(async (query: string) => [
    {
      id: 'dest-1',
      name: query,
      latitude: 14.818,
      longitude: 74.131,
      source: 'offline-karwar',
    },
  ]),
  calculatePedestrianRoute: jest.fn(async (_orig, dest) => ({
    destination: dest,
    totalDistanceMeters: 250,
    estimatedDurationSeconds: 180,
    steps: [
      {
        instruction: 'Walk straight 250 meters',
        distanceMeters: 250,
        coordinate: {
          latitude: 14.818,
          longitude: 74.131,
          accuracyMeters: null,
          headingDegrees: null,
          speedMetersPerSec: null,
          timestamp: Date.now(),
        },
      },
    ],
    polyline: [],
    mode: 'offline-karwar',
  })),
}));

describe('NavigationModule', () => {
  test('parseNavigateDestination extracts destination from "navigate to <place>"', () => {
    expect(parseNavigateDestination('navigate to Karwar Bus Stand')).toBe('Karwar Bus Stand');
    expect(parseNavigateDestination('take me to Apollo Pharmacy')).toBe('Apollo Pharmacy');
    expect(parseNavigateDestination('navigate')).toBeNull();
  });

  test('ModuleRegistry routes "navigate to <place>" to NavigationModule and returns SpeechMessage via SpeechArbiter', async () => {
    const registry = new ModuleRegistry();
    registry.register(NavigationModule);
    const speakCue = jest.fn();

    const messages = await registry.dispatchWithFallback({
      transcript: 'navigate to Karwar Bus Stand',
      lang: 'en-IN',
      speakCue,
    });

    expect(speakCue).toHaveBeenCalledWith('Searching for Karwar Bus Stand.', 'NORMAL');
    expect(messages[0].text).toContain('Route to Karwar Bus Stand, 250 m.');
    expect(messages[0].priority).toBe('HIGH');
  });
});
