jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  manipulateAsync: jest.fn(),
}));

jest.mock('../src/core/CameraService', () => ({
  cameraService: {
    release: jest.fn(),
    ensurePermission: jest.fn(async () => true),
    capturePhoto: jest.fn(),
  },
}));

jest.mock('react-native-geolocation-service', () => ({
  __esModule: true,
  default: {
    getCurrentPosition: jest.fn(),
    watchPosition: jest.fn(),
    clearWatch: jest.fn(),
  },
}));

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  },
}));

jest.mock('@dr.pogodin/react-native-fs', () => ({
  __esModule: true,
  default: {
    DocumentDirectoryPath: '/tmp',
    exists: jest.fn(async () => false),
    mkdir: jest.fn(async () => {}),
    readFile: jest.fn(async () => ''),
    writeFile: jest.fn(async () => {}),
  },
}));

jest.mock('@maplibre/maplibre-react-native', () => ({
  __esModule: true,
  OfflineManager: {
    getPacks: jest.fn(async () => []),
    createPack: jest.fn(async () => {}),
  },
}));

jest.mock('react-native', () => ({
  NativeModules: {},
  PermissionsAndroid: {
    PERMISSIONS: {},
    RESULTS: { GRANTED: 'granted' },
    requestMultiple: jest.fn(async () => ({})),
    check: jest.fn(async () => true),
  },
  Platform: { OS: 'android', Version: 33 },
}));

import { ModuleRegistry } from '../src/core/ModuleRegistry';
import { ObstacleModule } from '../src/modules/obstacle';
import { TextModule } from '../src/modules/text';
import { CurrencyModule } from '../src/modules/currency';
import { NavigationModule } from '../src/modules/NavigationModule';
import { SceneModule } from '../src/modules/scene';
import { EchoModule } from '../src/modules/echo';

describe('ModuleRegistry and Intent Routing', () => {
  let registry: ModuleRegistry;

  beforeEach(() => {
    registry = new ModuleRegistry();
    registry.register(ObstacleModule);
    registry.register(TextModule);
    registry.register(CurrencyModule);
    registry.register(NavigationModule);
    registry.register(SceneModule);
    registry.register(EchoModule);
  });

  test('registers and retrieves all core modules', () => {
    expect(registry.getAll().length).toBe(6);
    expect(registry.get('obstacle')).toBeDefined();
    expect(registry.get('text')).toBeDefined();
    expect(registry.get('currency')).toBeDefined();
    expect(registry.get('navigation')).toBeDefined();
    expect(registry.get('scene')).toBeDefined();
    expect(registry.get('echo')).toBeDefined();
  });

  test('resolves intents across English, Hindi, Kannada to modules', () => {
    expect(registry.resolve('Can you read this document?')?.id).toBe('text');
    expect(registry.resolve('kitne ka note hai')?.id).toBe('currency');
    expect(registry.resolve('Navigate to central station')?.id).toBe('navigation');
    expect(registry.resolve('ಸುತ್ತಮುತ್ತ ಏನು ಕಾಣುತ್ತಿದೆ')?.id).toBe('scene');
    expect(registry.resolve('Is there an obstacle ahead?')?.id).toBe('obstacle');
  });

  test('routes low-confidence / gibberish (< 0.4) to scene module', () => {
    expect(registry.resolve('xylophone quantum entanglement')?.id).toBe('scene');
  });

  test('asks clarification "Did you want X or Y?" for ambiguous phrases (0.4..0.7)', async () => {
    const res = await registry.dispatchWithFallback({
      transcript: 'check',
      lang: 'en-IN',
    });

    expect(res.length).toBe(1);
    expect(res[0].text).toMatch(/^Did you want .+ or .+\?$/);
  });

  test('built-in help handler lists commands', async () => {
    const res = await registry.dispatchWithFallback({
      transcript: 'help',
      lang: 'en-IN',
    });

    expect(res.length).toBe(1);
    expect(res[0].text).toContain('read text');
    expect(res[0].text).toContain('check currency');
    expect(res[0].text).toContain('repeat');
  });

  test('built-in repeat handler replays the last reply', async () => {
    const emptyRepeat = await registry.dispatchWithFallback({
      transcript: 'repeat',
      lang: 'en-IN',
    });
    expect(emptyRepeat[0].text).toBe('Nothing to repeat yet.');

    await registry.dispatchWithFallback({
      transcript: 'help',
      lang: 'en-IN',
    });

    const repeatRes = await registry.dispatchWithFallback({
      transcript: 'repeat',
      lang: 'en-IN',
    });
    expect(repeatRes[0].text).toContain('You can say:');
  });

  test('falls back to EchoModule when real modules are not registered yet', async () => {
    const echoOnly = new ModuleRegistry();
    echoOnly.register(EchoModule);

    const res = await echoOnly.dispatchWithFallback({
      transcript: 'read this sign',
      lang: 'en-IN',
    });
    expect(res[0].text).toBe(
      "I didn't understand. You can say detect objects, find an object, read text, or check currency."
    );
  });
});
