/** Design-system spacing scale (8-px base, mobile gutter 16) */
export const S = {
  xs: 8,
  sm: 12,
  md: 20,
  lg: 28,
  xl: 40,
  gutter: 16,
  margin: 20,
} as const;

/** Radius scale */
export const R = {
  sm: 8,
  md: 16,
  lg: 24,
  xl: 28,
  card: 28,
  full: 9999,
} as const;

/** Typography scale (min 16 px) */
export const T = {
  greeting: { fontSize: 36, fontWeight: '700' as const, letterSpacing: -0.5 },
  subtitle:  { fontSize: 18, fontWeight: '400' as const },
  bodyXL:    { fontSize: 22, fontWeight: '700' as const, lineHeight: 32 },
  bodyLG:    { fontSize: 20, fontWeight: '400' as const, lineHeight: 30 },
  labelLG:   { fontSize: 18, fontWeight: '700' as const, lineHeight: 24 },
  labelMD:   { fontSize: 17, fontWeight: '700' as const, lineHeight: 22 },
  labelSM:   { fontSize: 16, fontWeight: '600' as const, lineHeight: 22 },
} as const;
