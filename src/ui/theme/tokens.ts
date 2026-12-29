/**
 * Netra design-system tokens.
 * Source: netra_vision_system/DESIGN.md + Stitch HTML exports.
 * Three concrete themes (light, dark, hc) + auto (resolved at runtime).
 */

export type ThemeKey = 'auto' | 'light' | 'dark' | 'hc';

export interface NetraTheme {
  key: ThemeKey;
  // Backgrounds
  background: string;
  surface: string;          // card surface
  surfaceHigh: string;      // elevated card
  // Text
  onSurface: string;        // primary text
  onSurfaceVariant: string; // secondary text
  // Brand
  primary: string;          // main blue interactive
  onPrimary: string;        // text on primary fill
  primaryContainer: string; // button/orb gradient start
  // Orb gradient
  orbGradStart: string;
  orbGradMid: string;
  orbGradEnd: string;
  orbGlow: string;          // glow color (rgba string)
  // Borders / outlines
  outline: string;
  outlineVariant: string;
  // Status
  error: string;
  success: string;
  // Tab bar
  tabBackground: string;
  tabActive: string;
  tabInactive: string;
  // Shadows (platform-specific shadow props baked in as color string)
  shadowColor: string;
  // Elevation indicator (for HC: border instead of shadow)
  useBorderElevation: boolean;
  borderElevation: string;
}

export const LIGHT_THEME: NetraTheme = {
  key: 'light',
  background: '#F7F9FF',
  surface: '#FFFFFF',
  surfaceHigh: '#E9EDFF',
  onSurface: '#0B1220',
  onSurfaceVariant: '#4B5563',
  primary: '#005CAD',
  onPrimary: '#FFFFFF',
  primaryContainer: '#0575D7',
  orbGradStart: '#8EC5FF',
  orbGradMid: '#3B8FF3',
  orbGradEnd: '#1C73E8',
  orbGlow: 'rgba(59,143,243,0.35)',
  outline: '#717784',
  outlineVariant: '#E5E9F5',
  error: '#D32F2F',
  success: '#1F8A3D',
  tabBackground: '#FFFFFF',
  tabActive: '#3B8FF3',
  tabInactive: '#4B5563',
  shadowColor: '#0B1220',
  useBorderElevation: false,
  borderElevation: 'transparent',
};

export const DARK_THEME: NetraTheme = {
  key: 'dark',
  background: '#000000',
  surface: '#1C1C1E',
  surfaceHigh: '#2C2C2E',
  onSurface: '#FFFFFF',
  onSurfaceVariant: '#A1A1AA',
  primary: '#4DA3FF',
  onPrimary: '#000000',
  primaryContainer: '#1C73E8',
  orbGradStart: '#5AA4FA',
  orbGradMid: '#4DA3FF',
  orbGradEnd: '#1C73E8',
  orbGlow: 'rgba(77,163,255,0.4)',
  outline: '#3A3A3C',
  outlineVariant: '#3A3A3C',
  error: '#FF453A',
  success: '#30D158',
  tabBackground: '#1C1C1E',
  tabActive: '#4DA3FF',
  tabInactive: '#A1A1AA',
  shadowColor: '#000000',
  useBorderElevation: false,
  borderElevation: 'transparent',
};

export const HC_THEME: NetraTheme = {
  key: 'hc',
  background: '#000000',
  surface: '#000000',
  surfaceHigh: '#111111',
  onSurface: '#FFFFFF',
  onSurfaceVariant: '#FFFFFF',
  primary: '#FFD400',
  onPrimary: '#000000',
  primaryContainer: '#FFD400',
  orbGradStart: '#FFD400',
  orbGradMid: '#FFD400',
  orbGradEnd: '#FFD400',
  orbGlow: 'rgba(255,212,0,0.5)',
  outline: '#FFD400',
  outlineVariant: '#FFD400',
  error: '#FF453A',
  success: '#00FF41',
  tabBackground: '#000000',
  tabActive: '#FFD400',
  tabInactive: '#FFFFFF',
  shadowColor: '#FFD400',
  useBorderElevation: true,
  borderElevation: '#FFD400',
};

export const THEMES: Record<Exclude<ThemeKey, 'auto'>, NetraTheme> = {
  light: LIGHT_THEME,
  dark: DARK_THEME,
  hc: HC_THEME,
};

export function resolveTheme(key: ThemeKey, systemDark: boolean): NetraTheme {
  if (key === 'auto') return systemDark ? DARK_THEME : LIGHT_THEME;
  return THEMES[key];
}
