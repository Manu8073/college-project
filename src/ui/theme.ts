export const theme = {
  colors: {
    background: '#000000',
    surface: '#121212',
    primary: '#FFD600', // High-contrast yellow
    textPrimary: '#FFFFFF',
    textSecondary: '#A0A0A0',
    critical: '#FF3B30',
    success: '#34C759',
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
      color: '#FFFFFF',
    },
    subtitle: {
      fontSize: 20,
      fontWeight: '600' as const,
      color: '#A0A0A0',
    },
    body: {
      fontSize: 18,
      color: '#FFFFFF',
    },
    status: {
      fontSize: 16,
      fontWeight: '500' as const,
      color: '#FFD600',
    },
  },
};
