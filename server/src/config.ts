/**
 * Runtime configuration, read once from the environment.
 *
 * Everything has a default that works inside the container: the database,
 * sessions, and downloaded artwork live under `DATA_DIR` (mounted at `/config`),
 * and media folders are added as libraries from the web UI, limited to
 * `LIBRARY_ROOTS`.
 */
import path from 'node:path';
import { lockedSettings, type SettingName } from './settings.ts';

/**
 * OpenSubtitles allows one consumer key per application and bans apps that
 * make each user get their own, so Kino's key belongs here once its
 * maintainer registers Kino at https://www.opensubtitles.com/consumers.
 * OPENSUBTITLES_API_KEY overrides it.
 */
const OPENSUBTITLES_KEY = '';

export type HardwareAcceleration = 'none' | 'auto' | 'nvenc' | 'qsv' | 'vaapi';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  webDir: string;
  /** TMDB v3 API key or v4 read access token; optional, adds TMDB ahead of the keyless sources. */
  tmdbKey: string | null;
  /** The OpenSubtitles consumer key: Kino's own, or one set by whoever builds Kino. */
  openSubtitlesKey: string | null;
  /** Metadata sources to use, in order; `tmdb` only takes effect with a key. Empty turns lookups off. */
  metadataSources: string[];
  /** Minutes between automatic library rescans; 0 turns them off. */
  scanIntervalMinutes: number;
  /** True when users reach Kino over HTTPS (directly or through a tunnel): Secure cookies and HSTS. */
  https: boolean;
  /** True when a reverse proxy or tunnel in front sets the client address headers. */
  trustProxy: boolean;
  /** Folders libraries must live under; empty means anywhere the server can read. */
  libraryRoots: string[];
  ffmpegPath: string;
  ffprobePath: string;
  /** Where conversion output is written while it is being watched. */
  transcodeDir: string;
  /** Where live TV recordings are written. */
  recordingsDir: string;
  hardwareAcceleration: HardwareAcceleration;
  /** Whether HDR may be tone mapped on the GPU when a test shows it works; otherwise always on the CPU. */
  hardwareToneMapping: boolean;
  /** VA-API / QSV render device. */
  renderDevice: string;
  maxTranscodes: number;
  /** Generate seek-bar preview thumbnails the first time a title is played. */
  trickplay: boolean;
  /** Take backdrops and episode stills from the video when no source has any. */
  videoArtwork: boolean;
  /** Find intros and end credits in TV episodes after each scan, for the player's skip buttons. */
  detectIntros: boolean;
  /** Settings an environment variable fixes; the web app shows them but can't change them. */
  lockedSettings: SettingName[];
}

const KNOWN_SOURCES = ['tmdb', 'tvmaze', 'wikidata'];

function parseSources(value: string | undefined): string[] {
  if (value === undefined || !value.trim()) return KNOWN_SOURCES;
  if (value.trim().toLowerCase() === 'none') return [];
  const sources = value.split(',').map(source => source.trim().toLowerCase()).filter(Boolean);
  const unknown = sources.filter(source => !KNOWN_SOURCES.includes(source));
  if (unknown.length) throw new Error(`METADATA_SOURCES: unknown source ${unknown.join(', ')}. Use any of ${KNOWN_SOURCES.join(', ')}, or none.`);
  return [...new Set(sources)];
}

function flag(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8092);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const interval = Number(env.SCAN_INTERVAL_MINUTES ?? 60);
  if (!Number.isFinite(interval) || interval < 0) throw new Error('SCAN_INTERVAL_MINUTES must be 0 or more.');
  const maxTranscodes = Number(env.MAX_TRANSCODES ?? 3);
  if (!Number.isInteger(maxTranscodes) || maxTranscodes < 0 || maxTranscodes > 32) throw new Error('MAX_TRANSCODES must be between 0 and 32.');
  const acceleration = (env.HARDWARE_ACCELERATION ?? 'auto').trim().toLowerCase();
  if (!['none', 'auto', 'nvenc', 'qsv', 'vaapi'].includes(acceleration)) throw new Error('HARDWARE_ACCELERATION must be none, auto, nvenc, qsv or vaapi.');
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    webDir: path.resolve(env.WEB_DIR ?? './web/dist'),
    tmdbKey: env.TMDB_API_KEY?.trim() || null,
    openSubtitlesKey: env.OPENSUBTITLES_API_KEY?.trim() || OPENSUBTITLES_KEY || null,
    metadataSources: parseSources(env.METADATA_SOURCES),
    scanIntervalMinutes: interval,
    https: flag(env.HTTPS ?? env.SECURE_COOKIES),
    trustProxy: flag(env.TRUST_PROXY),
    libraryRoots: (env.LIBRARY_ROOTS ?? '').split(/[,;]/).map(root => root.trim()).filter(Boolean).map(root => path.resolve(root)),
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH ?? 'ffprobe',
    transcodeDir: path.resolve(env.TRANSCODE_DIR ?? path.join(dataDir, 'transcodes')),
    recordingsDir: path.resolve(env.RECORDINGS_DIR ?? path.join(dataDir, 'recordings')),
    hardwareAcceleration: acceleration as HardwareAcceleration,
    hardwareToneMapping: env.HARDWARE_TONE_MAPPING === undefined ? true : flag(env.HARDWARE_TONE_MAPPING),
    renderDevice: env.RENDER_DEVICE ?? '/dev/dri/renderD128',
    maxTranscodes,
    trickplay: env.TRICKPLAY === undefined ? true : flag(env.TRICKPLAY),
    videoArtwork: env.VIDEO_ARTWORK === undefined ? true : flag(env.VIDEO_ARTWORK),
    detectIntros: env.DETECT_INTROS === undefined ? true : flag(env.DETECT_INTROS),
    lockedSettings: lockedSettings(env),
  };
}
