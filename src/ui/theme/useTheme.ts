import { useColorScheme } from 'react-native';
import { getAppSettings } from '../../core/AppSettings';
import type { NetraTheme, ThemeKey } from './tokens';
import { DARK_THEME, HC_THEME, LIGHT_THEME, THEMES, resolveTheme } from './tokens';

/**
 * Returns the active NetraTheme based on the user's setting and
 * the system colour scheme. Re-renders when the system scheme changes.
 * This hook reads settings synchronously; it does NOT subscribe to setting
 * changes — the caller must pass the current themeKey from state.
 */
export function useTheme(themeKey?: ThemeKey): NetraTheme {
  const colorScheme = useColorScheme();
  const key = themeKey ?? getAppSettings().theme;
  return resolveTheme(key, colorScheme === 'dark');
}

export type { NetraTheme, ThemeKey };
export { LIGHT_THEME, DARK_THEME, HC_THEME, THEMES, resolveTheme };
