/**
 * The Kino server's API, as the TV app uses it. The server signs a device in
 * with a cookie; React Native keeps cookies in the system's cookie store, so
 * every request (and the video player's) carries them.
 */
import { Platform } from 'react-native';
import { APP_VERSION } from './version';

export { APP_VERSION };

export interface Avatar {
  color: string;
  emoji: string | null;
}

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
  avatar: Avatar;
  pin: boolean;
  /** A kids profile: a simpler Home with big posters, and no Live TV or settings. */
  kids?: boolean;
}

export interface Profile {
  id: number;
  username: string;
  avatar: Avatar;
  pin: boolean;
  active: boolean;
}

export type Quality = 'auto' | 'original' | '1080p' | '720p' | '480p';

export interface Preferences {
  accent: string;
  autoplayNext: boolean;
  subtitleLanguage: string;
  audioLanguage: string;
  subtitleSize: 'small' | 'medium' | 'large' | 'xlarge';
  subtitlePosition: 'bottom' | 'raised';
  quality: Quality;
  skipIntros: boolean;
  showHero: boolean;
  reduceMotion: boolean;
}

export interface Status {
  needsSetup: boolean;
  user: User | null;
  preferences: Preferences;
}

export interface Progress {
  position: number;
  duration: number | null;
  watched: boolean;
}

export interface Item {
  id: number;
  kind: 'movie' | 'show' | 'episode';
  title: string;
  year: number | null;
  overview: string | null;
  poster: string | null;
  backdrop: string | null;
  duration: number | null;
  season: number | null;
  episode: number | null;
  showId: number | null;
  showTitle: string | null;
  progress: Progress | null;
  genres: string[];
  rating: number | null;
  contentRating: string | null;
  inList: boolean;
  /** On the New episodes row: episodes added since the viewer last watched the show. */
  newEpisodes?: number;
  favorite?: boolean;
  logo?: string | null;
  unwatched?: number;
  addedAt?: number;
}

export interface Home {
  featured?: Item[];
  continueWatching: Item[];
  newEpisodes?: Item[];
  recommended?: { note: string; items: Item[] } | null;
  seasonal?: { title: string; note: string; items: Item[] } | null;
  because: { basedOn: { id: number; title: string }; items: Item[] } | null;
  myList: Item[];
  favorites?: Item[];
  recentMovies: Item[];
  recentShows: Item[];
}

/** A library's Discover tab: rows like Home's, from what's in it and what's popular online. */
export interface DiscoverRow {
  id: string;
  title: string;
  note?: string;
  wide?: boolean;
  genre?: string;
  items: Item[];
}

export interface Discover {
  rows: DiscoverRow[];
  chartsPending: boolean;
}

export interface Library {
  id: number;
  name: string;
  kind: 'movies' | 'shows' | 'music' | 'audiobooks';
  itemCount: number;
}

export interface SubtitleTrack {
  id: number | string;
  language: string | null;
  label: string;
  forced: boolean;
  url: string;
}

export interface AudioTrack {
  order: number;
  label: string;
  language: string | null;
  isDefault: boolean;
}

export interface ItemDetail {
  item: Item;
  tagline: string | null;
  cast: { id: number | null; name: string; character: string | null; photo: string | null }[];
  episodes?: Item[];
  similar?: Item[];
  next?: Item | null;
  /** For an episode: the audio and subtitle languages chosen for its show (null: no choice; '' subtitles: off). */
  showTracks?: { audioLanguage: string | null; subtitleLanguage: string | null } | null;
  markers?: { intro?: { start: number; end: number }; credits?: { start: number; end: number } };
  subtitles?: SubtitleTrack[];
  audioTracks?: AudioTrack[];
  media?: { width: number; height: number; codec: string; hdr: boolean; bitDepth: number } | null;
}

export interface Capabilities {
  containers: string[];
  videoCodecs: string[];
  audioCodecs: string[];
  tenBit: boolean;
  nativeHls: boolean;
}

export interface PlaybackInfo {
  mode: 'direct' | 'hls';
  url: string;
  sessionId?: string;
  reasons: string[];
  audio: number | null;
}

/** A file's details, for the ⋯ menu's Media info. */
export interface MediaInfo {
  library: string;
  fileName: string;
  path: string | null;
  size: number | null;
  addedAt: number;
  container: string | null;
  duration: number | null;
  bitrate: number | null;
  video: { codec: string; profile: string | null; width: number; height: number; bitDepth: number; hdr: boolean } | null;
  audio: { label: string; codec: string; channels: number; isDefault: boolean }[];
  subtitles: { label: string; codec: string; kind: 'embedded' | 'file'; playable: boolean }[];
}

/** A subtitle file found online, from the server's OpenSubtitles search. */
/** Names of the subtitle languages offered, by their two-letter code. */
export const LANGUAGE_NAMES: Record<string, string> = { en: 'English', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', sv: 'Swedish', da: 'Danish', no: 'Norwegian', fi: 'Finnish', pl: 'Polish', ru: 'Russian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', ar: 'Arabic', hi: 'Hindi', tr: 'Turkish' };

export interface OnlineSubtitle {
  fileId: number;
  language: string;
  release: string;
  downloads: number;
  hearingImpaired: boolean;
  trusted: boolean;
  machine: boolean;
  exactMatch: boolean;
}

/** Seek-bar previews: sheets of small frames, one every `interval` seconds. */
export interface TrickplayManifest {
  interval: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  sheets: number;
  count: number;
}

export interface Person {
  id: number;
  name: string;
  photo: string | null;
  birthDate: string | null;
  birthplace: string | null;
  bio: string | null;
  inLibrary: (Item & { character: string | null })[];
}

export interface PlayerCommand {
  kind: 'stop' | 'message';
  text: string;
  from: string;
}

export interface LiveProgram {
  channelId: number;
  start: number;
  end: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  category?: string | null;
  season?: number | null;
  episode?: number | null;
  isNew?: boolean;
  /** Set when this showing is scheduled to record, or recording. */
  recordingId?: number | null;
}

export interface LiveGuide {
  from: number;
  to: number;
  channels: LiveChannel[];
  programs: LiveProgram[];
}

export interface LiveChannel {
  id: number;
  number: string;
  name: string;
  logo: string | null;
  /** One of this viewer's favorite channels. */
  favorite?: boolean;
  now: LiveProgram | null;
  next: LiveProgram | null;
}

export interface LiveRecording {
  id: number;
  channelId: number | null;
  channelName: string;
  ruleId: number | null;
  title: string;
  subtitle: string | null;
  description: string | null;
  season: number | null;
  episode: number | null;
  start: number;
  end: number;
  status: 'scheduled' | 'recording' | 'done' | 'failed' | 'cancelled';
  size: number | null;
  error: string | null;
  watched?: boolean;
}

export interface LiveRule {
  id: number;
  title: string;
  channelName: string | null;
  newOnly: boolean;
  upcoming: number;
  startEarly?: number;
  endLate?: number;
  keep?: number | null;
  deleteWatched?: boolean;
}

export type LoginResult = { user: User; preferences: Preferences; twoFactorRequired?: undefined } | { twoFactorRequired: true; ticket: string };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let base = '';
let onUnauthorized: () => void = () => {};

export function setServer(address: string): void {
  base = address;
}

export function server(): string {
  return base;
}

export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

/** A server path as a full address, for images and video. */
export function absolute(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  return /^https?:\/\//i.test(path) ? path : base + path;
}

/** What the server shows on its dashboard for this device: "Kino for Android TV". */
export function platformName(): string {
  if (Platform.OS === 'ios') return 'Apple TV';
  const constants = Platform.constants as { Manufacturer?: string; Brand?: string };
  if (/amazon/i.test(constants.Manufacturer ?? '') || /amazon/i.test(constants.Brand ?? '')) return 'Fire TV';
  return 'Android TV';
}

const CLIENT = `KinoApp/${APP_VERSION} (${platformName()})`;

/** Turns what was typed into an address the app can use, or null. */
export function normalizeAddress(typed: string): string | null {
  let address = typed.trim();
  if (!address) return null;
  if (!/^https?:\/\//i.test(address)) address = `http://${address}`;
  address = address.replace(/\/+$/, '');
  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(address);
  if (!match) return null;
  return `${match[1].toLowerCase()}://${match[2]}`;
}

async function request<T>(method: string, path: string, body?: unknown, timeoutMs = 15000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(base + path, {
      method,
      headers: { 'User-Agent': CLIENT, Accept: 'application/json', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      credentials: 'include',
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(0, `Can't reach the server at ${base}.`);
  } finally {
    clearTimeout(timer);
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/profiles')) onUnauthorized();
    const message = data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
      ? (data as { error: string }).error
      : `Request failed (${response.status})`;
    throw new ApiError(response.status, message);
  }
  return data as T;
}

/** Whether Kino answers at an address; throws a message to show if not. */
export async function checkServer(address: string): Promise<Status> {
  const previous = base;
  base = address;
  try {
    const status = await request<Status>('GET', '/api/status', undefined, 8000);
    if (!status || typeof status !== 'object' || !('needsSetup' in status)) throw new ApiError(0, `That address answered, but it isn't a Kino server.`);
    return status;
  } catch (error) {
    base = previous;
    throw error;
  }
}

export const api = {
  status: () => request<Status>('GET', '/api/status'),
  login: (username: string, password: string) => request<LoginResult>('POST', '/api/login', { username, password }),
  loginTwoFactor: (ticket: string, code: string) => request<{ user: User; preferences: Preferences }>('POST', '/api/login/two-factor', { ticket, code }),
  logout: () => request<{ ok: true }>('POST', '/api/logout'),
  /** Saves some of the account's preferences; the server returns all of them. */
  savePreferences: (changes: Partial<Preferences>) => request<Preferences>('PUT', '/api/account/preferences', changes),
  profiles: () => request<Profile[]>('GET', '/api/profiles'),
  setPin: (password: string, pin: string | null) => request<User>('PUT', '/api/account/pin', { password, pin }),
  switchProfile: (userId: number, pin?: string) => request<{ ok: true }>('POST', '/api/profiles/switch', { userId, pin }),
  leaveProfile: () => request<{ ok: true }>('POST', '/api/profiles/leave'),

  home: () => request<Home>('GET', '/api/home'),
  libraries: () => request<Library[]>('GET', '/api/libraries'),
  libraryItems: (id: number) => request<Item[]>('GET', `/api/libraries/${id}/items`),
  discover: (id: number) => request<Discover>('GET', `/api/libraries/${id}/discover`),
  browse: (genre: string) => request<Item[]>('GET', `/api/browse?genre=${encodeURIComponent(genre)}`),
  item: (id: number) => request<ItemDetail>('GET', `/api/items/${id}`),
  search: (query: string) => request<Item[]>('GET', `/api/search?q=${encodeURIComponent(query)}`),
  setInList: (id: number, inList: boolean) => request<{ inList: boolean }>('PUT', `/api/items/${id}/list`, { inList }),
  setFavorite: (id: number, favorite: boolean) => request<{ favorite: boolean }>('PUT', `/api/items/${id}/favorite`, { favorite }),
  setShowTracks: (id: number, choice: { audioLanguage?: string; subtitleLanguage?: string }) => request<unknown>('PUT', `/api/items/${id}/tracks`, choice),
  setWatched: (id: number, watched: boolean) => request<{ ok: true }>('PUT', `/api/items/${id}/watched`, { watched }),

  playback: (id: number, capabilities: Capabilities, quality: Quality, audio: number | null) =>
    request<PlaybackInfo>('POST', `/api/items/${id}/playback`, { capabilities, quality, audio }, 60000),
  saveProgress: (id: number, position: number, duration: number | null, player: { player: string; paused: boolean; stream: string | null }) =>
    request<{ ok: true; command?: PlayerCommand | null; timeUp?: string | null }>('PUT', `/api/items/${id}/progress`, { position, duration, ...player }),
  stopTranscode: (sessionId: string) => request<{ ok: true }>('DELETE', `/api/transcode/${sessionId}`),

  mediaInfo: (id: number) => request<MediaInfo>('GET', `/api/items/${id}/media-info`),
  searchSubtitles: (id: number, language: string) => request<OnlineSubtitle[]>('GET', `/api/items/${id}/subtitles/search?language=${encodeURIComponent(language)}`, undefined, 30000),
  downloadSubtitles: (id: number, fileId: number, language: string) => request<{ id: number; remaining: number | null }>('POST', `/api/items/${id}/subtitles/download`, { fileId, language }, 30000),
  person: (id: number) => request<Person>('GET', `/api/people/${id}`),
  /** The seek previews, or null while the server is still making them (it answers 202). */
  trickplay: async (id: number): Promise<{ ready: boolean; manifest: TrickplayManifest | null }> => {
    const response = await fetch(`${base}/api/items/${id}/trickplay`, { headers: { 'User-Agent': CLIENT, Accept: 'application/json' }, credentials: 'include' });
    if (response.status === 200) return { ready: true, manifest: ((await response.json()) as { manifest: TrickplayManifest }).manifest };
    return { ready: response.status !== 202, manifest: null };
  },

  liveStatus: () => request<{ available: boolean; channels: number }>('GET', '/api/live'),
  liveChannels: () => request<LiveChannel[]>('GET', '/api/live/channels'),
  liveGuide: (from: number, hours: number) => request<LiveGuide>('GET', `/api/live/guide?from=${Math.round(from)}&hours=${hours}`),
  record: (channelId: number, start: number, series = false) => request<{ id: number; ruleId: number | null }>('POST', '/api/live/recordings', { channelId, start, series }),
  cancelRecording: (id: number) => request<{ ok: true }>('DELETE', `/api/live/recordings/${id}`),
  watchChannel: (id: number) => request<{ sessionId: string; playlist: string }>('POST', `/api/live/channels/${id}/watch`, {}, 60000),
  setChannelFavorite: (id: number, favorite: boolean) => request<{ favorite: boolean }>('PUT', `/api/live/channels/${id}/favorite`, { favorite }),
  recordings: () => request<{ recordings: LiveRecording[]; rules: LiveRule[] }>('GET', '/api/live/recordings'),
  playRecording: (id: number) => request<{ sessionId: string; playlist: string }>('POST', `/api/live/recordings/${id}/play`, {}, 60000),
  markRecordingWatched: (id: number) => request<{ ok: true }>('POST', `/api/live/recordings/${id}/watched`, {}),
  updateRule: (id: number, settings: { startEarly?: number; endLate?: number; keep?: number | null; deleteWatched?: boolean }) => request<LiveRule>('PATCH', `/api/live/rules/${id}`, settings),
  removeRule: (id: number) => request<{ ok: true }>('DELETE', `/api/live/rules/${id}`),
  stopLiveSession: (id: string) => request<{ ok: true }>('DELETE', `/api/live/sessions/${id}`),
};

export function runtime(seconds: number | null): string {
  if (!seconds) return '';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function episodeCode(item: Pick<Item, 'season' | 'episode'>): string {
  return `S${item.season ?? 0} E${item.episode ?? 0}`;
}

/** A random id for one open player, so an admin can control it. */
export function newPlayerId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = 'tv-';
  for (let i = 0; i < 20; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}
