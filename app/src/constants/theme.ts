import { Platform } from 'react-native';

export const Colors = {
  background: '#0B0B10',
  surface: '#15151D',
  surfaceRaised: '#1E1E29',
  border: '#2A2A38',
  text: '#F5F5FA',
  textSecondary: '#A0A0B4',
  textMuted: '#6C6C80',
  accent: '#8B5CF6',
  accentSoft: '#8B5CF633',
  success: '#22C55E',
  warning: '#F59E0B',
  danger: '#EF4444',
  pro: '#FBBF24',
} as const;

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const Radius = {
  sm: 8,
  md: 12,
  lg: 18,
  pill: 999,
} as const;

export const Fonts = Platform.select({
  ios: { rounded: 'ui-rounded', mono: 'ui-monospace' },
  default: { rounded: 'normal', mono: 'monospace' },
});

/** Stable, pleasant colour per preset id (used when a preset has no thumbnail). */
export function hueFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${hash % 360}, 55%, 32%)`;
}
