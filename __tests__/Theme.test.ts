import { resolveTheme, LIGHT_THEME, DARK_THEME, HC_THEME } from '../src/ui/theme/tokens';
import {
  getAppSettings,
  saveAppSettings,
  resetAppSettingsForTest,
  setTheme,
  setReduceMotion,
  setNavCameraEnabled,
} from '../src/core/AppSettings';

beforeEach(() => {
  resetAppSettingsForTest();
});

describe('resolveTheme', () => {
  it('auto + system light -> LIGHT_THEME', () => {
    expect(resolveTheme('auto', false).key).toBe('light');
  });

  it('auto + system dark -> DARK_THEME', () => {
    expect(resolveTheme('auto', true).key).toBe('dark');
  });

  it('light -> LIGHT_THEME regardless of system', () => {
    expect(resolveTheme('light', true).key).toBe('light');
  });

  it('dark -> DARK_THEME regardless of system', () => {
    expect(resolveTheme('dark', false).key).toBe('dark');
  });

  it('hc -> HC_THEME', () => {
    expect(resolveTheme('hc', false).key).toBe('hc');
  });

  it('HC_THEME uses border elevation not shadow', () => {
    expect(HC_THEME.useBorderElevation).toBe(true);
    expect(HC_THEME.borderElevation).toBe('#FFD400');
  });

  it('LIGHT_THEME and DARK_THEME do not use border elevation', () => {
    expect(LIGHT_THEME.useBorderElevation).toBe(false);
    expect(DARK_THEME.useBorderElevation).toBe(false);
  });

  it('all themes have required text and tab tokens', () => {
    [LIGHT_THEME, DARK_THEME, HC_THEME].forEach((t) => {
      expect(t.background).toBeTruthy();
      expect(t.surface).toBeTruthy();
      expect(t.onSurface).toBeTruthy();
      expect(t.onSurfaceVariant).toBeTruthy();
      expect(t.primary).toBeTruthy();
      expect(t.tabBackground).toBeTruthy();
      expect(t.tabActive).toBeTruthy();
      expect(t.tabInactive).toBeTruthy();
    });
  });
});

describe('AppSettings theme, reduceMotion, navCameraEnabled', () => {
  it('defaults are safe', () => {
    const s = getAppSettings();
    expect(s.theme).toBe('auto');
    expect(s.reduceMotion).toBe(false);
    expect(s.navCameraEnabled).toBe(true);
  });

  it('setTheme persists value', () => {
    setTheme('dark');
    expect(getAppSettings().theme).toBe('dark');
    setTheme('hc');
    expect(getAppSettings().theme).toBe('hc');
  });

  it('setReduceMotion persists value', () => {
    setReduceMotion(true);
    expect(getAppSettings().reduceMotion).toBe(true);
  });

  it('setNavCameraEnabled persists value', () => {
    setNavCameraEnabled(false);
    expect(getAppSettings().navCameraEnabled).toBe(false);
  });

  it('saveAppSettings updates partial fields safely', () => {
    saveAppSettings({ theme: 'light', reduceMotion: true });
    const s = getAppSettings();
    expect(s.theme).toBe('light');
    expect(s.reduceMotion).toBe(true);
    expect(s.navCameraEnabled).toBe(true);
  });
});
