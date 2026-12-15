/**
 * Colours and sizes. Android TV lays a 1080p screen out as 960×540 points,
 * Apple TV as 1920×1080, so every size goes through `s()`, which scales a size
 * meant for a 960-point-wide screen to this one.
 */
import { Dimensions } from 'react-native';

const width = Dimensions.get('window').width || 960;
const factor = width / 960;

export function s(size: number): number {
  return Math.round(size * factor);
}

export const colors = {
  background: '#0b0b0c',
  surface: '#17171a',
  raised: '#232328',
  text: '#f4f4f5',
  soft: '#c9c9ce',
  muted: '#8e8e96',
  accent: '#f5a300',
  danger: '#e5484d',
  scrim: 'rgba(11, 11, 12, 0.72)',
};

let accent = colors.accent;

/** The signed-in person's accent colour, from their Kino preferences. */
export function setAccent(value: string | undefined): void {
  if (value && /^#[0-9a-f]{6}$/i.test(value)) accent = value;
}

export function accentColor(): string {
  return accent;
}

let reduceMotion = false;

/** The signed-in person's Reduce motion preference: focus stops growing and moving. */
export function setReduceMotion(value: boolean): void {
  reduceMotion = value;
}

export function motionReduced(): boolean {
  return reduceMotion;
}

export const type = {
  hero: { fontSize: s(34), fontWeight: '800' as const, color: colors.text },
  title: { fontSize: s(22), fontWeight: '700' as const, color: colors.text },
  heading: { fontSize: s(15), fontWeight: '700' as const, color: colors.text },
  body: { fontSize: s(12), color: colors.soft, lineHeight: s(18) },
  small: { fontSize: s(10), color: colors.muted },
};

/** Room left at the screen's edges, which some TVs cut off. */
export const edge = { horizontal: s(48), vertical: s(27) };
