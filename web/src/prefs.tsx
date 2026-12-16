/**
 * The signed-in user's preferences, shared through React context, and their
 * effect on the page: theme, accent color, card size, and motion are CSS
 * custom properties and attributes on `<html>`, so every component follows
 * them without re-rendering.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, type Preferences } from './api';

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'midnight',
  accent: '#f5a300',
  cardSize: 'medium',
  homeRows: ['continue', 'newEpisodes', 'because', 'recommended', 'seasonal', 'favorites', 'mylist', 'recentMovies', 'recentShows', 'genres'],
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

export const ACCENTS = ['#f5a300', '#ff3b30', '#ff6a00', '#e8e8e8', '#00c46a', '#00a3ff', '#3d5afe', '#e0007a'];

const CARD_WIDTHS = { small: '128px', medium: '160px', large: '200px' };

/** Picks black or white text for good contrast on the accent color. */
function inkFor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255).map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return luminance > 0.35 ? '#14110a' : '#ffffff';
}

const CACHE_KEY = 'kino-appearance';

/** The last appearance this browser showed, so the first paint already uses it (no theme flash on load). */
export function cachedPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Partial<Preferences> | null;
    return saved ? { ...DEFAULT_PREFERENCES, ...saved } : DEFAULT_PREFERENCES;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function applyPreferences(preferences: Preferences): void {
  const { theme, accent, cardSize, reduceMotion, subtitleSize } = preferences;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ theme, accent, cardSize, reduceMotion, subtitleSize }));
  } catch {
    // Storage may be unavailable (private mode); the theme still applies.
  }
  const root = document.documentElement;
  root.dataset.theme = preferences.theme;
  root.dataset.motion = preferences.reduceMotion ? 'reduce' : 'full';
  root.dataset.subtitles = preferences.subtitleSize;
  root.style.setProperty('--accent', preferences.accent);
  root.style.setProperty('--accent-ink', inkFor(preferences.accent));
  root.style.setProperty('--card-width', CARD_WIDTHS[preferences.cardSize]);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', preferences.theme === 'light' ? '#f4f5f8' : preferences.theme === 'oled' ? '#000000' : '#0d0f14');
}

interface PreferencesValue {
  preferences: Preferences;
  update(changes: Partial<Preferences>): Promise<void>;
}

const PreferencesContext = createContext<PreferencesValue>({ preferences: DEFAULT_PREFERENCES, update: async () => {} });

export function PreferencesProvider({ initial, children }: { initial: Preferences; children: ReactNode }) {
  const [preferences, setPreferences] = useState(initial);

  useEffect(() => applyPreferences(preferences), [preferences]);
  useEffect(() => setPreferences(initial), [initial]);

  const update = useCallback(async (changes: Partial<Preferences>) => {
    // Show the change at once; the server's cleaned copy replaces it.
    setPreferences(current => ({ ...current, ...changes }));
    setPreferences(await api.savePreferences(changes));
  }, []);

  return <PreferencesContext.Provider value={{ preferences, update }}>{children}</PreferencesContext.Provider>;
}

export const usePreferences = (): PreferencesValue => useContext(PreferencesContext);
