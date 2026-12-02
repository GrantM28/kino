/**
 * Per-user display and playback preferences, validated field by field so a
 * client can only store known keys with values of the right shape.
 */

export const HOME_ROWS = ['continue', 'mylist', 'recentMovies', 'recentShows', 'genres'] as const;

export interface Preferences {
  theme: 'midnight' | 'oled' | 'slate' | 'light';
  accent: string;
  cardSize: 'small' | 'medium' | 'large';
  homeRows: (typeof HOME_ROWS)[number][];
  showHero: boolean;
  autoplayNext: boolean;
  subtitleLanguage: string;
  subtitleSize: 'small' | 'medium' | 'large';
  quality: 'auto' | 'original' | '1080p' | '720p' | '480p';
  reduceMotion: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'midnight',
  accent: '#f5b942',
  cardSize: 'medium',
  homeRows: ['continue', 'mylist', 'recentMovies', 'recentShows', 'genres'],
  showHero: true,
  autoplayNext: true,
  subtitleLanguage: '',
  subtitleSize: 'medium',
  quality: 'auto',
  reduceMotion: false,
};

const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);

/** Merges stored and submitted values over the defaults, dropping anything invalid. */
export function cleanPreferences(input: Record<string, unknown>, base: Preferences = DEFAULT_PREFERENCES): Preferences {
  const result: Preferences = { ...base };
  if (oneOf(input.theme, ['midnight', 'oled', 'slate', 'light'] as const)) result.theme = input.theme;
  if (typeof input.accent === 'string' && /^#[0-9a-f]{6}$/i.test(input.accent)) result.accent = input.accent.toLowerCase();
  if (oneOf(input.cardSize, ['small', 'medium', 'large'] as const)) result.cardSize = input.cardSize;
  if (Array.isArray(input.homeRows)) result.homeRows = [...new Set(input.homeRows.filter(row => oneOf(row, HOME_ROWS)))] as Preferences['homeRows'];
  if (typeof input.showHero === 'boolean') result.showHero = input.showHero;
  if (typeof input.autoplayNext === 'boolean') result.autoplayNext = input.autoplayNext;
  if (typeof input.subtitleLanguage === 'string' && /^([a-z]{2,3}(-[A-Z]{2})?)?$/.test(input.subtitleLanguage)) result.subtitleLanguage = input.subtitleLanguage;
  if (oneOf(input.subtitleSize, ['small', 'medium', 'large'] as const)) result.subtitleSize = input.subtitleSize;
  if (oneOf(input.quality, ['auto', 'original', '1080p', '720p', '480p'] as const)) result.quality = input.quality;
  if (typeof input.reduceMotion === 'boolean') result.reduceMotion = input.reduceMotion;
  return result;
}
