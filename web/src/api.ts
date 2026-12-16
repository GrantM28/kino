/**
 * Typed client for the Kino server API. Every request is same-origin JSON,
 * which is also what the server's cross-site protection expects.
 */

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
  twoFactor: boolean;
  maxRating: string | null;
  libraries: number[] | null;
  avatar: Avatar;
  /** Switching to this profile on a shared device needs a PIN. */
  pin: boolean;
  /** A kids profile: a simpler home with big posters, and no Live TV or settings. */
  kids?: boolean;
  /** Screen time: minutes a day, or null for no limit. */
  dailyMinutes?: number | null;
  /** Screen time: "HH:MM-HH:MM" when nothing plays, or null. */
  bedtime?: string | null;
}

export interface ScreenTime {
  dailyMinutes: number | null;
  bedtime: string | null;
  usedMinutes: number;
  remainingMinutes: number | null;
  blocked: 'daily' | 'bedtime' | null;
  message: string | null;
}

export interface WatchStats {
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  days: { day: string; seconds: number }[];
  top: { id: number; title: string; kind: string; poster: string | null; seconds: number }[];
  /** When an admin looks at someone else's. */
  screenTime?: ScreenTime;
}

export interface HistoryEntry {
  itemId: number;
  watchedAt: number;
  position: number;
  duration: number | null;
  watched: boolean;
  item: Item;
}

export interface Avatar {
  color: string;
  emoji: string | null;
}

/** The choices the server accepts for an avatar (see `server/src/auth.ts`). */
export const AVATAR_COLORS = ['#e5484d', '#f76b15', '#f5a300', '#30a46c', '#12a594', '#0090ff', '#6e56cf', '#d6409f'];
export const AVATAR_EMOJI = [
  '🦊', '🐼', '🐯', '🐸', '🐙', '🦄', '🐧', '🐶', '🐱', '🦁', '🐻', '🐨',
  '🚀', '🎸', '⚽', '🎨', '🌵', '🍕', '👾', '🤖', '👻', '🌈', '⭐', '🔥',
];

/** Someone signed in on this device, shown in the profile picker. */
export interface Profile {
  id: number;
  username: string;
  avatar: Avatar;
  pin: boolean;
  active: boolean;
}

export type Theme = 'midnight' | 'oled' | 'slate' | 'light';
export interface ShowTracks {
  audioLanguage: string | null;
  subtitleLanguage: string | null;
}

export type HomeRow = 'continue' | 'newEpisodes' | 'listening' | 'liveNow' | 'because' | 'recommended' | 'seasonal' | 'favorites' | 'mylist' | 'recentMovies' | 'recentShows' | 'recentMusic' | 'genres';
export type Quality = 'auto' | 'original' | '1080p' | '720p' | '480p';

export interface Preferences {
  theme: Theme;
  accent: string;
  cardSize: 'small' | 'medium' | 'large';
  homeRows: HomeRow[];
  showHero: boolean;
  autoplayNext: boolean;
  subtitleLanguage: string;
  audioLanguage: string;
  subtitleSize: 'small' | 'medium' | 'large' | 'xlarge';
  subtitleColor: 'white' | 'yellow' | 'cyan' | 'green';
  subtitleBackground: 'none' | 'translucent' | 'solid';
  subtitlePosition: 'bottom' | 'raised';
  quality: Quality;
  reduceMotion: boolean;
  skipIntros: boolean;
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
  playable: 'direct' | 'maybe' | 'unsupported' | null;
  addedAt: number;
  progress: Progress | null;
  genres: string[];
  rating: number | null;
  contentRating: string | null;
  inList: boolean;
  favorite?: boolean;
  /** The title's name as artwork, shown in place of the title text. */
  logo?: string | null;
  unwatched?: number;
  /** On the New episodes row: episodes added since the viewer last watched the show. */
  newEpisodes?: number;
  episodeCount?: number;
}

export interface Person {
  id: number;
  name: string;
  photo: string | null;
  birthDate: string | null;
  deathDate: string | null;
  birthplace: string | null;
  bio: string | null;
  bioSource: string | null;
  inLibrary: (Item & { character: string | null })[];
  knownFor: { title: string; year: number | null; kind: 'movie' | 'show' }[];
}

export interface TrickplayManifest {
  interval: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  sheets: number;
  count: number;
}

export interface MatchCandidate {
  source: string;
  sourceLabel: string;
  id: string;
  title: string;
  year: number | null;
  overview: string;
  /** The same title found on other sources. */
  alsoOn?: { source: string; id: string; sourceLabel: string }[];
}

export interface ScanResult {
  added: number;
  updated: number;
  removed: number;
  skipped: string[];
  error?: string;
}

export type LibraryKind = 'movies' | 'shows' | 'music' | 'audiobooks';

export interface Album {
  id: number;
  title: string;
  year: number | null;
  artist: { id: number; name: string };
  cover: string | null;
  trackCount: number;
  duration: number;
  genres: string[];
  addedAt: number;
}

export interface Artist {
  id: number;
  name: string;
  image: string | null;
  albumCount: number;
}

export interface Track {
  id: number;
  title: string;
  artist: string;
  disc: number | null;
  track: number | null;
  duration: number | null;
  album: { id: number; title: string; cover: string | null };
}

export interface Book {
  id: number;
  title: string;
  author: string | null;
  narrator: string | null;
  year: number | null;
  cover: string | null;
  duration: number | null;
  addedAt: number;
  progress: { position: number; finished: boolean; updatedAt: number } | null;
}

export interface BookDetail extends Book {
  libraryId: number;
  overview: string | null;
  genres: string[];
  files: { id: number; offset: number; duration: number | null }[];
  chapters: { title: string; start: number }[];
}

export interface Library {
  id: number;
  name: string;
  kind: LibraryKind;
  path?: string;
  last_scan_at?: number | null;
  itemCount: number;
  scanning: boolean;
  lastResult?: ScanResult | null;
}

export interface Status {
  needsSetup: boolean;
  user: User | null;
  preferences: Preferences;
  metadataEnabled: boolean;
  metadataSources?: string[];
}

export type ArtworkType = 'poster' | 'backdrop' | 'logo';

export interface MetadataFields {
  title: string;
  year: number | null;
  overview: string | null;
  tagline: string | null;
  genres: string[];
  rating: number | null;
  contentRating: string | null;
}

/** A title as the metadata and image editors see it. */
export interface Editable {
  kind: 'movie' | 'show' | 'episode';
  fields: MetadataFields;
  editable: (keyof MetadataFields)[];
  /** Fields and artwork set by hand, which refreshes leave alone. */
  edited: string[];
  images: Partial<Record<ArtworkType, string | null>>;
  source: string | null;
}

export interface ImageOption {
  type: ArtworkType;
  url: string;
  preview: string;
  width: number | null;
  height: number | null;
  language: string | null;
  source: string;
}

export interface Home {
  /** A random handful with backdrops for the banner, different on every visit. */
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
  genres: { name: string; count: number }[];
}

export interface SubtitleTrack {
  id: number | string;
  language: string | null;
  label: string;
  forced: boolean;
  hearingImpaired: boolean;
  url: string;
  /** Added in Kino (not a file beside the video), so an admin may remove it. */
  removable: boolean;
}

export interface OnlineSubtitle {
  fileId: number;
  language: string;
  release: string;
  downloads: number;
  hearingImpaired: boolean;
  foreignPartsOnly: boolean;
  trusted: boolean;
  machine: boolean;
  exactMatch: boolean;
}

/** A server setting as the web app sees it; keys only say whether they're set. */
export interface SettingView<T> {
  locked: boolean;
  /** The environment variable that sets it, and wins when it's set. */
  env: string;
  value: T;
}

export interface SecretValue {
  set: boolean;
  last4: string | null;
}

export type MetadataSourceName = 'tmdb' | 'tvmaze' | 'wikidata';

export interface ServerSettingsView {
  settings: {
    tmdbKey: SettingView<SecretValue>;
    openSubtitlesKey: SettingView<SecretValue>;
    metadataSources: SettingView<MetadataSourceName[]>;
    videoArtwork: SettingView<boolean>;
    scanIntervalMinutes: SettingView<number>;
    detectIntros: SettingView<boolean>;
    trickplay: SettingView<boolean>;
    maxTranscodes: SettingView<number>;
  };
  /** The sources in use now, in order. */
  metadataSources: { name: MetadataSourceName; label: string; kinds: ('movie' | 'show')[] }[];
  openSubtitles: OpenSubtitlesStatus;
}

export type SettingsPatch = Partial<{
  tmdbKey: string | null;
  openSubtitlesKey: string | null;
  metadataSources: MetadataSourceName[];
  videoArtwork: boolean;
  scanIntervalMinutes: number;
  detectIntros: boolean;
  trickplay: boolean;
  maxTranscodes: number;
}>;

export interface OpenSubtitlesStatus {
  /** Whether this server has an OpenSubtitles API key. */
  available: boolean;
  username: string | null;
  refused: boolean;
}

export interface AudioTrack {
  order: number;
  label: string;
  language: string | null;
  isDefault: boolean;
}

export interface MediaInfo {
  library: string;
  fileName: string;
  /** Where the file is on the server; admins only. */
  path: string | null;
  size: number | null;
  modifiedAt: number | null;
  addedAt: number;
  metadata: { source: string; id: string | null } | null;
  /** Whether ffprobe read the file's streams. */
  probed: boolean;
  container: string | null;
  duration: number | null;
  bitrate: number | null;
  video: { codec: string; profile: string | null; width: number; height: number; bitDepth: number; hdr: boolean; pixelFormat: string | null } | null;
  audio: { label: string; language: string | null; codec: string; channels: number; isDefault: boolean }[];
  subtitles: { label: string; codec: string; kind: 'embedded' | 'file'; playable: boolean; path: string | null }[];
}

export interface Collection {
  id: number;
  name: string;
  items: Item[];
  poster: string | null;
  backdrop: string | null;
}

export interface ItemDetail {
  item: Item;
  tagline: string | null;
  cast: { id: number | null; name: string; character: string | null; photo: string | null }[];
  matchLocked: boolean;
  episodes?: Item[];
  similar?: Item[];
  collection?: Collection | null;
  next?: Item | null;
  /** For an episode: the audio and subtitle languages chosen for its show (null: no choice; '' subtitles: off). */
  showTracks?: ShowTracks | null;
  /** Where the intro and end credits are, when the server found them. */
  markers?: { intro?: { start: number; end: number }; credits?: { start: number; end: number } };
  /** Trailer files beside the media, and a YouTube trailer the metadata sources named. */
  trailers?: { files: { id: number; name: string }[]; youtube: string | null };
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

/** What an admin asked of a player, delivered with its next progress report. */
export interface PlayerCommand {
  kind: 'stop' | 'message';
  text: string;
  from: string;
}

export interface PlaybackInfo {
  mode: 'direct' | 'hls';
  url: string;
  sessionId?: string;
  reasons: string[];
  audio: number | null;
  height?: number;
  /** The video is copied as it is; only the container and audio change. */
  videoCopied?: boolean;
}

export interface SessionInfo {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface LibraryTask {
  libraryId: number;
  library: string;
  phase: 'scan' | 'covers' | 'lookup';
  done: number;
  total: number;
  current: string | null;
  startedAt: number;
}

export interface Dashboard {
  server: { version: string | null; startedAt: number; node: string; platform: string; memory: number };
  activity: {
    task: LibraryTask | null;
    waitingScans: string[];
    waitingLookups: string[];
    retrying: string[];
    intros: { enabled: boolean; current: { show: string; season: number } | null; queued: number; paused?: boolean };
    thumbnails: { enabled: boolean; current: number | null; queued: number };
    conversions: number;
  };
  playing: {
    /** Null for a player too old to take commands. */
    player: string | null;
    username: string;
    itemId: number;
    title: string;
    position: number;
    duration: number | null;
    paused: boolean;
    client: string;
    address: string;
    startedAt: number;
    /** A stop was sent and the player hasn't picked it up yet. */
    stopping: boolean;
    method: 'direct' | 'remux' | 'convert';
    quality: string | null;
    reasons: string[];
  }[];
  libraries: {
    id: number;
    name: string;
    kind: LibraryKind;
    titles: number;
    episodes: number;
    bytes: number;
    hours: number;
    waitingForLookup: number;
    unmatched: number;
    missingPosters: number;
    lastScanAt: number | null;
    busy: boolean;
    lastResult: { error?: string } | null;
  }[];
  users: { id: number; username: string; isAdmin: boolean; twoFactor: boolean; lastSeenAt: number | null; watched: number }[];
  events: SecurityEvent[];
}

/** A row on a library's Discover tab. */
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

export interface SecurityEvent {
  id: number;
  at: number;
  type: string;
  userId: number | null;
  username: string | null;
  ip: string | null;
  detail: string | null;
}

export interface Activity {
  transcoding: { id: string; username: string; itemId: number; title: string; quality: string; reasons: string[]; position: number; startedAt: number; paused: boolean }[];
  encoder: { ffmpeg: boolean; version: string | null; encoder: string | null; hardware: boolean; toneMapping?: string | null; gpuNote?: string | null } | null;
  libraryRoots: string[];
  metadataSources?: { name: string; label: string; kinds: string[] }[];
}

export type LoginResult = { user: User; preferences: Preferences; twoFactorRequired?: undefined } | { twoFactorRequired: true; ticket: string };

export type HealthStatus = 'ok' | 'info' | 'warn' | 'error';

export interface HealthCheck {
  id: string;
  title: string;
  status: HealthStatus;
  detail: string;
  items?: { label: string; note?: string }[];
}

export interface BackupSummary {
  version: number;
  users: number;
  admins: number;
  titles: number;
  libraries: number;
}

export type PushTopic = 'recordings' | 'episodes';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Called when any request comes back 401, so the app can return to sign-in. */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

/** Watch together: the shared clock of a room (see `server/src/rooms.ts`). */
export interface RoomState {
  itemId: number;
  playing: boolean;
  position: number;
  /** Server time in ms when `position` was true. */
  at: number;
  by: string | null;
  byId: number | null;
  action: 'start' | 'play' | 'pause' | 'seek' | 'title';
}

export interface RoomViewer {
  userId: number;
  name: string;
  avatar: Avatar;
}

export interface RoomMessage {
  id: number;
  userId: number;
  name: string;
  avatar: Avatar;
  text: string;
  at: number;
}

export interface RoomSnapshot {
  id: string;
  state: RoomState;
  viewers: RoomViewer[];
  messages: RoomMessage[];
  now: number;
}

export interface LiveTuner {
  id: number;
  kind: 'hdhomerun' | 'm3u';
  name: string;
  url: string;
  guideUrl: string | null;
  tunerCount: number | null;
  channelCount: number;
  refreshedAt: number | null;
  guideRefreshedAt: number | null;
  error: string | null;
  inUse: number;
}

export interface LiveProgram {
  channelId: number;
  start: number;
  end: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  category: string | null;
  season: number | null;
  episode: number | null;
  isNew: boolean;
  recordingId: number | null;
}

export interface LiveChannel {
  id: number;
  number: string;
  name: string;
  logo: string | null;
  group: string | null;
  hidden: boolean;
  /** One of this viewer's favorite channels. */
  favorite?: boolean;
  now: LiveProgram | null;
  next: LiveProgram | null;
}

export interface LiveGuide {
  from: number;
  to: number;
  channels: LiveChannel[];
  programs: LiveProgram[];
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
  /** Minutes it starts early and ends late. */
  startEarly: number;
  endLate: number;
  watched: boolean;
}

export interface LiveRule {
  id: number;
  title: string;
  channelId: number | null;
  channelName: string | null;
  newOnly: boolean;
  upcoming: number;
  /** Minutes its recordings start early and end late. */
  startEarly: number;
  endLate: number;
  /** Keep only this many of the newest recordings (null: all). */
  keep: number | null;
  /** Delete recordings a day after they've been watched. */
  deleteWatched: boolean;
}

export type AudioKind = 'album' | 'book';

export interface AudioFields {
  title: string;
  author: string | null;
  narrator: string | null;
  year: number | null;
  overview: string | null;
  genres: string[];
}

/** An album or book as its editor sees it. */
export interface AudioEditable {
  kind: AudioKind;
  fields: AudioFields;
  cover: string | null;
  editable: (keyof AudioFields)[];
  edited: string[];
  match: { source: string; id: string } | null;
}

export interface AudioCandidate {
  source: string;
  sourceLabel: string;
  id: string;
  title: string;
  byline: string | null;
  year: number | null;
  overview: string | null;
  cover: string | null;
}

const audioPath = (kind: AudioKind, id: number) => `/api/${kind === 'album' ? 'albums' : 'books'}/${id}`;

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/account/') && !url.startsWith('/api/profiles')) onUnauthorized();
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : `Request failed (${response.status})`;
    throw new ApiError(response.status, message);
  }
  return data as T;
}

export const api = {
  liveStatus: () => request<{ available: boolean; channels: number }>('GET', '/api/live'),
  liveTuners: () => request<LiveTuner[]>('GET', '/api/live/tuners'),
  addLiveTuner: (tuner: { kind: 'hdhomerun' | 'm3u'; url: string; guideUrl: string; name: string }) => request<LiveTuner>('POST', '/api/live/tuners', tuner),
  updateLiveTuner: (id: number, changes: { name?: string; guideUrl?: string }) => request<LiveTuner[]>('PATCH', `/api/live/tuners/${id}`, changes),
  refreshLiveTuner: (id: number) => request<LiveTuner[]>('POST', `/api/live/tuners/${id}/refresh`),
  removeLiveTuner: (id: number) => request<LiveTuner[]>('DELETE', `/api/live/tuners/${id}`),
  setChannelHidden: (id: number, hidden: boolean) => request<{ ok: true }>('PUT', `/api/live/channels/${id}/hidden`, { hidden }),
  liveChannels: (all = false) => request<LiveChannel[]>('GET', `/api/live/channels${all ? '?all=1' : ''}`),
  liveGuide: (from: number, hours: number) => request<LiveGuide>('GET', `/api/live/guide?from=${from}&hours=${hours}`),
  searchLiveGuide: (query: string) => request<LiveProgram[]>('GET', `/api/live/search?q=${encodeURIComponent(query)}`),
  watchChannel: (id: number) => request<{ sessionId: string; playlist: string }>('POST', `/api/live/channels/${id}/watch`),
  playRecording: (id: number) => request<{ sessionId: string; playlist: string }>('POST', `/api/live/recordings/${id}/play`),
  stopLiveSession: (id: string) => request<{ ok: true }>('DELETE', `/api/live/sessions/${id}`),
  recordings: () => request<{ recordings: LiveRecording[]; rules: LiveRule[] }>('GET', '/api/live/recordings'),
  record: (channelId: number, start: number, series?: { newOnly: boolean; anyChannel: boolean }) =>
    request<{ id: number; ruleId: number | null }>('POST', '/api/live/recordings', { channelId, start, ...(series ? { series: true, ...series } : {}) }),
  removeRecording: (id: number) => request<{ ok: true }>('DELETE', `/api/live/recordings/${id}`),
  removeRule: (id: number) => request<{ ok: true }>('DELETE', `/api/live/rules/${id}`),
  updateRule: (id: number, settings: Partial<Pick<LiveRule, 'startEarly' | 'endLate' | 'keep' | 'deleteWatched'>>) => request<LiveRule>('PATCH', `/api/live/rules/${id}`, settings),
  markRecordingWatched: (id: number) => request<{ ok: true }>('POST', `/api/live/recordings/${id}/watched`),
  setChannelFavorite: (id: number, favorite: boolean) => request<{ favorite: boolean }>('PUT', `/api/live/channels/${id}/favorite`, { favorite }),
  status: () => request<Status>('GET', '/api/status'),
  setup: (username: string, password: string, setupCode: string) => request<{ user: User; preferences: Preferences }>('POST', '/api/setup', { username, password, setupCode }),
  login: (username: string, password: string) => request<LoginResult>('POST', '/api/login', { username, password }),
  loginTwoFactor: (ticket: string, code: string) => request<{ user: User; preferences: Preferences }>('POST', '/api/login/two-factor', { ticket, code }),
  logout: () => request<{ ok: true }>('POST', '/api/logout'),
  addSubtitles: (itemId: number, fileName: string, data: string) => request<{ id: number; subtitles: SubtitleTrack[] }>('POST', `/api/items/${itemId}/subtitles`, { fileName, data }),
  searchSubtitles: (itemId: number, language: string) => request<OnlineSubtitle[]>('GET', `/api/items/${itemId}/subtitles/search?language=${encodeURIComponent(language)}`),
  downloadSubtitles: (itemId: number, fileId: number, language: string) => request<{ id: number; subtitles: SubtitleTrack[]; remaining: number | null }>('POST', `/api/items/${itemId}/subtitles/download`, { fileId, language }),
  serverSettings: () => request<ServerSettingsView>('GET', '/api/admin/settings'),
  saveServerSettings: (patch: SettingsPatch) => request<ServerSettingsView>('PUT', '/api/admin/settings', patch),
  checkKey: (name: 'tmdbKey' | 'openSubtitlesKey', key?: string) => request<{ ok: true }>('POST', '/api/admin/settings/check', { name, key }),
  openSubtitles: () => request<OpenSubtitlesStatus>('GET', '/api/opensubtitles'),
  setOpenSubtitlesAccount: (account: { username: string; password: string } | null) => request<OpenSubtitlesStatus>('PUT', '/api/opensubtitles/account', account ?? { username: '', password: '' }),
  removeSubtitles: (id: number) => request<{ subtitles: SubtitleTrack[] }>('DELETE', `/api/subtitles/${id}`),
  createRoom: (itemId: number, position: number) => request<RoomSnapshot>('POST', '/api/rooms', { itemId, position }),
  setRoomState: (room: string, change: { playing: boolean; position: number; itemId?: number }) => request<RoomState>('POST', `/api/rooms/${encodeURIComponent(room)}/state`, change),
  sayInRoom: (room: string, text: string) => request<RoomMessage>('POST', `/api/rooms/${encodeURIComponent(room)}/messages`, { text }),
  profiles: () => request<Profile[]>('GET', '/api/profiles'),
  switchProfile: (userId: number, pin?: string) => request<{ ok: true }>('POST', '/api/profiles/switch', { userId, pin }),
  leaveProfile: () => request<{ ok: true }>('POST', '/api/profiles/leave'),
  removeProfile: (userId: number) => request<{ ok: true }>('DELETE', `/api/profiles/${userId}`),
  setAvatar: (avatar: Avatar) => request<User>('PUT', '/api/account/avatar', avatar),
  setPin: (password: string, pin: string | null) => request<User>('PUT', '/api/account/pin', { password, pin }),

  savePreferences: (changes: Partial<Preferences>) => request<Preferences>('PUT', '/api/account/preferences', changes),
  changePassword: (currentPassword: string, newPassword: string) => request<{ ok: true }>('PUT', '/api/account/password', { currentPassword, newPassword }),
  sessions: () => request<SessionInfo[]>('GET', '/api/account/sessions'),
  endSession: (id: string) => request<{ ok: true }>('DELETE', `/api/account/sessions/${id}`),
  endOtherSessions: () => request<{ revoked: number }>('POST', '/api/account/sessions/revoke-others'),
  startTwoFactor: (password: string) => request<{ secret: string; uri: string }>('POST', '/api/account/two-factor/start', { password }),
  confirmTwoFactor: (code: string) => request<{ recoveryCodes: string[] }>('POST', '/api/account/two-factor/confirm', { code }),
  disableTwoFactor: (password: string) => request<{ ok: true }>('POST', '/api/account/two-factor/disable', { password }),
  newRecoveryCodes: (password: string) => request<{ recoveryCodes: string[] }>('POST', '/api/account/two-factor/recovery-codes', { password }),

  home: () => request<Home>('GET', '/api/home'),
  libraries: () => request<Library[]>('GET', '/api/libraries'),
  addLibrary: (name: string, kind: LibraryKind, path: string) => request<Library>('POST', '/api/libraries', { name, kind, path }),
  removeLibrary: (id: number) => request<{ ok: true }>('DELETE', `/api/libraries/${id}`),
  scanLibrary: (id: number) => request<{ queued: true }>('POST', `/api/libraries/${id}/scan`),
  refreshMetadata: (id: number) => request<{ queued: true }>('POST', `/api/libraries/${id}/refresh-metadata`),
  libraryItems: (id: number) => request<Item[]>('GET', `/api/libraries/${id}/items`),
  music: (libraryId: number) => request<{ recent: Album[]; albums: Album[]; artists: Artist[] }>('GET', `/api/libraries/${libraryId}/music`),
  album: (id: number) => request<{ album: Album; tracks: Track[]; more: Album[] }>('GET', `/api/albums/${id}`),
  artist: (id: number) => request<{ artist: Artist; albums: Album[]; tracks: Track[] }>('GET', `/api/artists/${id}`),
  books: (libraryId: number) => request<{ listening: Book[]; recent: Book[]; books: Book[] }>('GET', `/api/libraries/${libraryId}/books`),
  book: (id: number) => request<BookDetail>('GET', `/api/books/${id}`),
  saveBookProgress: (id: number, position: number, finished?: boolean) => request<Book['progress']>('PUT', `/api/books/${id}/progress`, { position, finished }),
  listening: () => request<{ books: Book[]; albums: Album[] }>('GET', '/api/listening'),
  searchAudio: (query: string) => request<{ albums: Album[]; artists: Artist[]; books: Book[] }>('GET', `/api/search/audio?q=${encodeURIComponent(query)}`),
  discover: (id: number) => request<Discover>('GET', `/api/libraries/${id}/discover`),
  mediaInfo: (id: number) => request<MediaInfo>('GET', `/api/items/${id}/media-info`),
  item: (id: number) => request<ItemDetail>('GET', `/api/items/${id}`),
  search: (query: string) => request<Item[]>('GET', `/api/search?q=${encodeURIComponent(query)}`),
  saveProgress: (id: number, position: number, duration: number | null, player?: { player: string; paused: boolean; stream: string | null }) =>
    request<{ ok: true; command?: PlayerCommand | null; timeUp?: string | null }>('PUT', `/api/items/${id}/progress`, { position, duration, ...player }),
  /** Stops someone's playback, or shows them a message; admins only. */
  controlPlayer: (player: string, action: 'stop' | 'message', text: string) => request<{ ok: true }>('POST', `/api/admin/playing/${encodeURIComponent(player)}`, { action, text }),
  setWatched: (id: number, watched: boolean) => request<{ ok: true }>('PUT', `/api/items/${id}/watched`, { watched }),
  playback: (id: number, capabilities: Capabilities, quality: Quality, audio: number | null) => request<PlaybackInfo>('POST', `/api/items/${id}/playback`, { capabilities, quality, audio }),
  collections: () => request<Collection[]>('GET', '/api/collections'),
  collection: (id: number) => request<Collection>('GET', `/api/collections/${id}`),
  person: (id: number) => request<Person>('GET', `/api/people/${id}`),
  setInList: (id: number, inList: boolean) => request<{ inList: boolean }>('PUT', `/api/items/${id}/list`, { inList }),
  setShowTracks: (id: number, choice: { audioLanguage?: string; subtitleLanguage?: string }) => request<ShowTracks>('PUT', `/api/items/${id}/tracks`, choice),
  setFavorite: (id: number, favorite: boolean) => request<{ favorite: boolean }>('PUT', `/api/items/${id}/favorite`, { favorite }),
  refreshItem: (id: number) => request<{ ok: true }>('POST', `/api/items/${id}/refresh`),
  editable: (id: number) => request<Editable>('GET', `/api/items/${id}/edit`),
  saveMetadata: (id: number, fields: Partial<MetadataFields>) => request<Editable>('PUT', `/api/items/${id}/edit`, fields),
  revertMetadata: (id: number) => request<Editable>('DELETE', `/api/items/${id}/edit`),
  imageOptions: (id: number) => request<ImageOption[]>('GET', `/api/items/${id}/images`),
  setImage: (id: number, type: ArtworkType, image: { url: string } | { data: string }) => request<Editable>('PUT', `/api/items/${id}/images/${type}`, image),
  removeImage: (id: number, type: ArtworkType) => request<Editable>('DELETE', `/api/items/${id}/images/${type}`),
  resetImage: (id: number, type: ArtworkType) => request<Editable>('POST', `/api/items/${id}/images/${type}/reset`),
  myList: () => request<Item[]>('GET', '/api/mylist'),
  genres: () => request<{ name: string; count: number }[]>('GET', '/api/genres'),
  browse: (genre: string) => request<Item[]>('GET', `/api/browse?genre=${encodeURIComponent(genre)}`),
  matchCandidates: (id: number, query: string, year: string) => request<MatchCandidate[]>('GET', `/api/items/${id}/match?q=${encodeURIComponent(query)}&year=${encodeURIComponent(year)}`),
  setMatch: (id: number, source: string, sourceId: string) => request<{ ok: true }>('POST', `/api/items/${id}/match`, { source, id: sourceId }),
  audioEditable: (kind: AudioKind, id: number) => request<AudioEditable>('GET', `${audioPath(kind, id)}/edit`),
  saveAudio: (kind: AudioKind, id: number, fields: Partial<AudioFields>) => request<AudioEditable>('PUT', `${audioPath(kind, id)}/edit`, fields),
  revertAudio: (kind: AudioKind, id: number) => request<AudioEditable>('DELETE', `${audioPath(kind, id)}/edit`),
  audioCandidates: (kind: AudioKind, id: number, title: string, by: string) =>
    request<{ title: string; by: string; results: AudioCandidate[] }>('GET', `${audioPath(kind, id)}/match?title=${encodeURIComponent(title)}&by=${encodeURIComponent(by)}`),
  setAudioMatch: (kind: AudioKind, id: number, source: string, sourceId: string) => request<AudioEditable>('POST', `${audioPath(kind, id)}/match`, { source, id: sourceId }),
  uploadAudioCover: (kind: AudioKind, id: number, data: string) => request<AudioEditable>('PUT', `${audioPath(kind, id)}/cover`, { data }),
  stopTranscode: (sessionId: string) => request<{ ok: true }>('DELETE', `/api/transcode/${sessionId}`),

  users: () => request<User[]>('GET', '/api/users'),
  addUser: (username: string, password: string, isAdmin: boolean) => request<User>('POST', '/api/users', { username, password, isAdmin }),
  screenTime: () => request<ScreenTime>('GET', '/api/account/screen-time'),
  watchStats: (userId?: number) => request<WatchStats>('GET', userId ? `/api/users/${userId}/stats` : '/api/account/stats'),
  watchHistory: (userId?: number, before?: number) => request<HistoryEntry[]>('GET', `${userId ? `/api/users/${userId}/history` : '/api/account/history'}${before ? `?before=${before}` : ''}`),
  updateUser: (id: number, changes: { isAdmin?: boolean; password?: string; resetTwoFactor?: boolean; maxRating?: string | null; libraries?: number[] | null; kids?: boolean; dailyMinutes?: number | null; bedtime?: string | null }) => request<User>('PATCH', `/api/users/${id}`, changes),
  removeUser: (id: number) => request<{ ok: true }>('DELETE', `/api/users/${id}`),
  signOutUser: (id: number) => request<{ revoked: number }>('POST', `/api/users/${id}/revoke-sessions`),
  folders: (folder: string | null) => request<{ path: string | null; parent: string | null; folders: { name: string; path: string }[]; truncated: boolean }>('GET', `/api/admin/folders${folder ? `?path=${encodeURIComponent(folder)}` : ''}`),
  events: () => request<SecurityEvent[]>('GET', '/api/admin/events'),
  health: () => request<{ status: HealthStatus; checks: HealthCheck[]; restorePending: boolean }>('GET', '/api/admin/health'),
  /** Uploads a backup to restore at the next restart. */
  restoreBackup: async (file: File): Promise<{ staged: true; summary: BackupSummary }> => {
    const response = await fetch('/api/admin/restore', { method: 'POST', headers: { 'Content-Type': 'application/x-sqlite3' }, body: file });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, (data as { error?: string }).error ?? 'That backup could not be restored.');
    return data as { staged: true; summary: BackupSummary };
  },
  cancelRestore: () => request<{ ok: true }>('DELETE', '/api/admin/restore'),
  restartServer: () => request<{ ok: true }>('POST', '/api/admin/restart'),
  pushKey: () => request<{ publicKey: string; topics: PushTopic[] }>('GET', '/api/push/key'),
  pushStatus: (endpoint: string) => request<{ topics: PushTopic[] | null }>('POST', '/api/push/status', { endpoint }),
  pushSubscribe: (subscription: PushSubscriptionJSON, topics: PushTopic[]) => request<{ topics: PushTopic[] }>('POST', '/api/push/subscribe', { subscription, topics }),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true }>('DELETE', '/api/push/subscribe', { endpoint }),
  pushTest: () => request<{ sent: number }>('POST', '/api/push/test'),
  activity: () => request<Activity>('GET', '/api/admin/activity'),
  dashboard: () => request<Dashboard>('GET', '/api/admin/dashboard'),
};

/** Formats seconds as `1h 42m` or `42m`. */
/** A past moment in words: "today", "yesterday", "3 days ago", "2 weeks ago", then a date. */
export function ago(ms: number, now = Date.now()): string {
  const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 28) return `${Math.floor(days / 7)} week${days < 14 ? '' : 's'} ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}

/** When a title arrived: a movie's or episode's file, or a show's newest episode. */
export const addedLabel = (item: Item) => `${item.kind === 'show' ? 'Updated' : 'Added'} ${ago(item.addedAt)}`;

export function runtime(seconds: number | null): string {
  if (!seconds) return '';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** Formats seconds as a clock: `1:02:03` or `2:03`. */
/**
 * A picture size's quality class. Films are often cropped to widescreen
 * (1920×1040, 1920×800), so the width counts as much as the height.
 */
export function qualityClass(width: number, height: number): string {
  if (width >= 3200 || height >= 1800) return '4K';
  if (width >= 1800 || height >= 1000) return '1080p';
  if (width >= 1200 || height >= 700) return '720p';
  if (height >= 560) return '576p';
  return `${height}p`;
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
  return `S${String(item.season ?? 0).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')}`;
}
