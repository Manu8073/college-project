jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    release: jest.fn(),
    ensurePermission: jest.fn(async () => true),
    capturePhoto: jest.fn(),
  },
}));

import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { NavigationModule, parseNavigateDestination } from '../src/modules/NavigationModule';
import {
  buildChoiceListPrompt,
  parseChoiceAnswer,
  parseYesNoAnswer,
  resolveChoiceWithRetry,
  resolveYesNoWithRetry,
} from '../src/modules/navigation/services/voice/navigationVoiceChoice';
import type { DestinationPlace } from '../src/modules/navigation/types/navigation.types';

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

describe('N1 — Navigation voice confirmation & destination choice', () => {
  const samplePlaces: DestinationPlace[] = [
    { id: '1', name: 'Apollo Pharmacy', latitude: 14.81, longitude: 74.13, distanceMeters: 220 },
    { id: '2', name: 'Apollo Clinic', latitude: 14.812, longitude: 74.131, distanceMeters: 480 },
    { id: '3', name: 'City Hospital', latitude: 14.815, longitude: 74.135, distanceMeters: 1200 },
    { id: '4', name: 'Karwar Bus Stand', latitude: 14.818, longitude: 74.14, distanceMeters: 1500 },
  ];

  test('parseYesNoAnswer accepts all yes/no words, normalizes, and rejects unclear/empty', () => {
    const yesWords = [
      'yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'start', 'go',
      'go ahead', 'correct', 'right', 'haan', 'haa', 'houdu', 'avunu',
      'Please yes navigation', 'OK!',
    ];
    for (const w of yesWords) {
      expect(parseYesNoAnswer(w)).toBe('yes');
    }

    const noWords = [
      'no', 'nope', 'cancel', 'stop', "don't", 'wrong', 'nahi', 'illa', 'beda',
      'please cancel navigation',
    ];
    for (const w of noWords) {
      expect(parseYesNoAnswer(w)).toBe('no');
    }

    expect(parseYesNoAnswer('')).toBe('empty');
    expect(parseYesNoAnswer('   ')).toBe('empty');
    expect(parseYesNoAnswer('maybe')).toBe('unclear');
    expect(parseYesNoAnswer('yesterday')).toBe('unclear'); // whole word only
    expect(parseYesNoAnswer('yes no')).toBe('unclear');
    expect(parseYesNoAnswer('bus stand')).toBe('unclear');
  });

  test('resolveYesNoWithRetry: unclear/empty retries once then falls back to buttons without starting', async () => {
    const spoken: string[] = [];
    const listen = jest.fn(async () => 'maybe');
    const res = await resolveYesNoWithRetry({
      placeName: 'Bus Stand',
      speak: async (t) => { spoken.push(t); },
      listen,
      getButtonChoice: () => null,
      isMounted: () => true,
    });

    expect(res.outcome).toBe('unclear');
    expect(listen).toHaveBeenCalledTimes(3);
    expect(spoken).toEqual([
      'Should I start navigation to Bus Stand?',
      "Sorry, I didn't hear that. Say yes to start, or no to cancel.",
      'Please say yes or no.',
      'Navigation cancelled. Say navigate to try again.',
    ]);

    // Empty never starts
    const spokenEmpty: string[] = [];
    const resEmpty = await resolveYesNoWithRetry({
      placeName: 'Bus Stand',
      speak: async (t) => { spokenEmpty.push(t); },
      listen: async () => '',
      getButtonChoice: () => null,
      isMounted: () => true,
    });
    expect(resEmpty.outcome).toBe('empty');
    expect(spokenEmpty[spokenEmpty.length - 1]).toBe(
      'Navigation cancelled. Say navigate to try again.'
    );
  });

  test('resolveYesNoWithRetry: button tap wins and skips further voice listen', async () => {
    let btn: 'yes' | 'no' | null = null;
    const res = await resolveYesNoWithRetry({
      placeName: 'Bus Stand',
      speak: async () => {},
      listen: async () => {
        btn = 'yes';
        return '';
      },
      getButtonChoice: () => btn,
      isMounted: () => true,
    });
    expect(res).toEqual({ outcome: 'button', choice: 'yes' });
  });

  test('buildChoiceListPrompt formats max 3 nearest places with name and distance only', () => {
    const prompt = buildChoiceListPrompt(samplePlaces, 0);
    expect(prompt).toBe(
      'I found 4 places. One, Apollo Pharmacy, 220 meters. Two, Apollo Clinic, 480 meters. Three, City Hospital, 1.2 kilometers. Say a number or a name.'
    );
  });

  test('parseChoiceAnswer supports numbers, ordinals, last, name, ambiguous, repeat, none, next', () => {
    const page = samplePlaces.slice(0, 3);
    expect(parseChoiceAnswer('1', page)).toMatchObject({ type: 'index', index: 0 });
    expect(parseChoiceAnswer('first', page)).toMatchObject({ type: 'index', index: 0 });
    expect(parseChoiceAnswer('two', page)).toMatchObject({ type: 'index', index: 1 });
    expect(parseChoiceAnswer('second', page)).toMatchObject({ type: 'index', index: 1 });
    expect(parseChoiceAnswer('3', page)).toMatchObject({ type: 'index', index: 2 });
    expect(parseChoiceAnswer('third', page)).toMatchObject({ type: 'index', index: 2 });
    expect(parseChoiceAnswer('last', page)).toMatchObject({ type: 'index', index: 2 });

    expect(parseChoiceAnswer('city hospital', page)).toMatchObject({
      type: 'name',
      index: 2,
      place: page[2],
    });
    expect(parseChoiceAnswer('apollo', page)).toEqual({ type: 'ambiguous' });
    expect(parseChoiceAnswer('repeat', page)).toEqual({ type: 'repeat' });
    expect(parseChoiceAnswer('none', page)).toEqual({ type: 'none' });
    expect(parseChoiceAnswer('cancel', page)).toEqual({ type: 'none' });
    expect(parseChoiceAnswer('next', page)).toEqual({ type: 'next' });
  });

  test('resolveChoiceWithRetry: ambiguous asks for number, repeat re-reads, none cancels, button wins', async () => {
    const spoken: string[] = [];
    const answers = ['repeat', 'apollo', '2'];
    const res = await resolveChoiceWithRetry({
      matches: samplePlaces,
      speak: async (t) => { spoken.push(t); },
      listen: async () => answers.shift() ?? '',
      getButtonChoice: () => null,
      onPageChange: () => {},
      isMounted: () => true,
    });
    expect(res).toEqual({
      outcome: 'selected',
      place: samplePlaces[1],
      source: 'index',
    });
    expect(spoken).toContain('Say one, two, or three.');

    // "none" exits choice to re-ask destination
    const resNone = await resolveChoiceWithRetry({
      matches: samplePlaces,
      speak: async () => {},
      listen: async () => 'none',
      getButtonChoice: () => null,
      onPageChange: () => {},
      isMounted: () => true,
    });
    expect(resNone).toEqual({ outcome: 'none' });

    // Unclear twice -> Cancelled. Say navigate to try again., never auto-picks
    const unclearSpoken: string[] = [];
    const resUnclear = await resolveChoiceWithRetry({
      matches: samplePlaces,
      speak: async (t) => { unclearSpoken.push(t); },
      listen: async () => 'random words',
      getButtonChoice: () => null,
      onPageChange: () => {},
      isMounted: () => true,
    });
    expect(resUnclear).toEqual({ outcome: 'unclear' });
    expect(unclearSpoken[unclearSpoken.length - 1]).toBe(
      'Cancelled. Say navigate to try again.'
    );

    // Button tap cancels voice listen and wins
    let tapped: DestinationPlace | null = null;
    const resBtn = await resolveChoiceWithRetry({
      matches: samplePlaces,
      speak: async () => {},
      listen: async () => {
        tapped = samplePlaces[0];
        return '';
      },
      getButtonChoice: () => tapped,
      onPageChange: () => {},
      isMounted: () => true,
    });
    expect(resBtn).toEqual({
      outcome: 'selected',
      place: samplePlaces[0],
      source: 'button',
    });
  });
});
