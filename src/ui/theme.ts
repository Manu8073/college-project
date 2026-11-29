import { palette } from './colors';

export const theme = {
  colors: {
    background: palette.background,
    surface: palette.card,
    primary: palette.gold,
    textPrimary: palette.text,
    textSecondary: palette.secondaryText,
    critical: palette.danger,
    success: palette.success,
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
  },
  typography: {
    title: {
      fontSize: 28,
      fontWeight: '700' as const,
      color: palette.text,
    },
    subtitle: {
      fontSize: 20,
      fontWeight: '600' as const,
      color: palette.secondaryText,
    },
    body: {
      fontSize: 18,
      color: palette.text,
    },
    status: {
      fontSize: 16,
      fontWeight: '500' as const,
      color: palette.gold,
    },
  },
};
