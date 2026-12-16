/**
 * Per-user display and playback preferences, validated field by field so a
 * client can only store known keys with values of the right shape.
 */

export const HOME_ROWS = ['continue', 'newEpisodes', 'listening', 'liveNow', 'because', 'recommended', 'seasonal', 'favorites', 'mylist', 'recentMovies', 'recentShows', 'recentMusic', 'genres'] as const;
type HomeRow = (typeof HOME_ROWS)[number];
/** The rows that existed before layouts recorded which rows they had seen. */
const ORIGINAL_ROWS: HomeRow[] = ['continue', 'mylist', 'recentMovies', 'recentShows', 'genres'];

export interface Preferences {
  theme: 'midnight' | 'oled' | 'slate' | 'light';
  accent: string;
  cardSize: 'small' | 'medium' | 'large';
  homeRows: HomeRow[];
  /**
   * The rows this layout knows about. A row added to Kino later is not in it,
   * so it is added to the user's Home once; a row they turned off stays off.
   */
  rowsSeen: HomeRow[];
  showHero: boolean;
  autoplayNext: boolean;
  subtitleLanguage: string;
  /** The audio language to pick when a file has several; '' plays the file's default track. */
  audioLanguage: string;
  subtitleSize: 'small' | 'medium' | 'large' | 'xlarge';
  subtitleColor: 'white' | 'yellow' | 'cyan' | 'green';
  /** Behind the text: nothing but an outline, a translucent box, or a solid one. */
  subtitleBackground: 'none' | 'translucent' | 'solid';
  /** Raised keeps subtitles clear of the player controls and burned-in text. */
  subtitlePosition: 'bottom' | 'raised';
  quality: 'auto' | 'original' | '1080p' | '720p' | '480p';
  reduceMotion: boolean;
  /** Skip a detected intro without waiting for the button. */
  skipIntros: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'midnight',
  accent: '#f5a300',
  cardSize: 'medium',
  homeRows: ['continue', 'newEpisodes', 'listening', 'liveNow', 'because', 'recommended', 'seasonal', 'favorites', 'mylist', 'recentMovies', 'recentShows', 'recentMusic', 'genres'],
  rowsSeen: [...HOME_ROWS],
  showHero: true,
  autoplayNext: true,
  subtitleLanguage: '',
  audioLanguage: '',
  subtitleSize: 'medium',
  subtitleColor: 'white',
  subtitleBackground: 'translucent',
  subtitlePosition: 'bottom',
  quality: 'auto',
  reduceMotion: false,
  skipIntros: false,
};

const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);

/** Merges stored and submitted values over the defaults, dropping anything invalid. */
export function cleanPreferences(input: Record<string, unknown>, base: Preferences = DEFAULT_PREFERENCES): Preferences {
  const result: Preferences = { ...base };
  if (oneOf(input.theme, ['midnight', 'oled', 'slate', 'light'] as const)) result.theme = input.theme;
  if (typeof input.accent === 'string' && /^#[0-9a-f]{6}$/i.test(input.accent)) result.accent = input.accent.toLowerCase();
  if (oneOf(input.cardSize, ['small', 'medium', 'large'] as const)) result.cardSize = input.cardSize;
  if (Array.isArray(input.homeRows)) {
    result.homeRows = [...new Set(input.homeRows.filter(row => oneOf(row, HOME_ROWS)))] as HomeRow[];
    // A layout someone chose covers every row that exists now; an older saved one only the original rows.
    result.rowsSeen = Array.isArray(input.rowsSeen) ? (input.rowsSeen.filter(row => oneOf(row, HOME_ROWS)) as HomeRow[]) : base === DEFAULT_PREFERENCES ? [...ORIGINAL_ROWS] : [...HOME_ROWS];
  }
  for (const row of HOME_ROWS) {
    if (!result.rowsSeen.includes(row)) {
      // Place it after the closest row that comes before it in the default order.
      const before = HOME_ROWS.slice(0, HOME_ROWS.indexOf(row)).reverse().find(earlier => result.homeRows.includes(earlier));
      const at = before ? result.homeRows.indexOf(before) + 1 : 0;
      result.homeRows = [...result.homeRows.slice(0, at), row, ...result.homeRows.slice(at)];
      result.rowsSeen = [...result.rowsSeen, row];
    }
  }
  if (typeof input.showHero === 'boolean') result.showHero = input.showHero;
  if (typeof input.autoplayNext === 'boolean') result.autoplayNext = input.autoplayNext;
  if (typeof input.audioLanguage === 'string' && /^([a-z]{2,3}(-[A-Z]{2})?)?$/.test(input.audioLanguage)) result.audioLanguage = input.audioLanguage;
  if (typeof input.subtitleLanguage === 'string' && /^([a-z]{2,3}(-[A-Z]{2})?)?$/.test(input.subtitleLanguage)) result.subtitleLanguage = input.subtitleLanguage;
  if (oneOf(input.subtitleSize, ['small', 'medium', 'large', 'xlarge'] as const)) result.subtitleSize = input.subtitleSize;
  if (oneOf(input.subtitleColor, ['white', 'yellow', 'cyan', 'green'] as const)) result.subtitleColor = input.subtitleColor;
  if (oneOf(input.subtitleBackground, ['none', 'translucent', 'solid'] as const)) result.subtitleBackground = input.subtitleBackground;
  if (oneOf(input.subtitlePosition, ['bottom', 'raised'] as const)) result.subtitlePosition = input.subtitlePosition;
  if (oneOf(input.quality, ['auto', 'original', '1080p', '720p', '480p'] as const)) result.quality = input.quality;
  if (typeof input.reduceMotion === 'boolean') result.reduceMotion = input.reduceMotion;
  if (typeof input.skipIntros === 'boolean') result.skipIntros = input.skipIntros;
  return result;
}
