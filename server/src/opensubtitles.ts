/**
 * Finding subtitles on OpenSubtitles.com for a movie or episode, and
 * downloading one into Kino.
 *
 * OpenSubtitles needs two things: Kino's consumer key (one per application,
 * see `config.ts`), and, for more than a handful of downloads a day, the
 * admin's own OpenSubtitles account. The account's password is kept in the
 * database so Kino can sign in again when its 24-hour token runs out; it is
 * never sent back to a browser.
 *
 * What leaves the server: the title, year, season and episode, the TMDB id
 * when there is one, and the video file's OpenSubtitles hash (64 KB from each
 * end plus the size, not the file). Only when an admin searches.
 */
import fs from 'node:fs/promises';
import type { Db } from './db.ts';
import { SettingError } from './settings.ts';

const API = 'https://api.opensubtitles.com/api/v1';
const TIMEOUT_MS = 15_000;
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;
/** Tokens last 24 hours; sign in again a little before that. */
const TOKEN_LIFETIME_MS = 23 * 3_600_000;

export interface SubtitleTarget {
  kind: 'movie' | 'episode';
  title: string;
  year: number | null;
  /** The movie's TMDB id, or for an episode its show's. */
  tmdbId: number | null;
  season: number | null;
  episode: number | null;
  /** The video file, hashed so OpenSubtitles can match subtitles made for this exact release. */
  file: string | null;
}

export interface SubtitleResult {
  fileId: number;
  language: string;
  release: string;
  downloads: number;
  hearingImpaired: boolean;
  foreignPartsOnly: boolean;
  trusted: boolean;
  /** Made by a machine or an AI, not a person. */
  machine: boolean;
  /** Made for this exact video file. */
  exactMatch: boolean;
}

export class OpenSubtitlesError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The OpenSubtitles hash: the file size plus the first and last 64 KB read as little-endian 64-bit numbers, wrapping. */
export async function movieHash(file: string): Promise<string | null> {
  const CHUNK = 65_536;
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const { size } = await handle.stat();
    if (size < CHUNK) return null;
    const head = Buffer.alloc(CHUNK);
    const tail = Buffer.alloc(CHUNK);
    await handle.read(head, 0, CHUNK, 0);
    await handle.read(tail, 0, CHUNK, size - CHUNK);
    let sum = BigInt(size);
    for (const buffer of [head, tail]) for (let at = 0; at < CHUNK; at += 8) sum = (sum + buffer.readBigUInt64LE(at)) & 0xffffffffffffffffn;
    return sum.toString(16).padStart(16, '0');
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Where a download may come from: OpenSubtitles' own HTTPS hosts, nowhere else. */
export function isOpenSubtitlesLink(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(^|\.)opensubtitles\.(com|org)$/.test(url.hostname);
  } catch {
    return false;
  }
}

/** Asks OpenSubtitles whether an API key works; throws a message for the admin if not. */
export async function checkOpenSubtitlesKey(key: string, version: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API}/infos/formats`, { headers: { Accept: 'application/json', 'Api-Key': key, 'User-Agent': `Kino v${version}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SettingError(502, "Couldn't reach OpenSubtitles to check the key. Check the server's internet connection and try again.");
  }
  if (response.status === 401 || response.status === 403) throw new SettingError(400, 'OpenSubtitles rejected this key. Copy it from opensubtitles.com → API consumers.');
  if (!response.ok) throw new SettingError(502, `OpenSubtitles answered HTTP ${response.status}. Try again in a minute.`);
}

export class OpenSubtitles {
  private db: Db;
  private key: string | null;
  private userAgent: string;
  private session: { token: string; base: string; expires: number } | null = null;
  /** Set when the stored account was refused, so Kino stops signing in with it until it changes. */
  private refused = false;

  constructor(db: Db, key: string | null, version: string) {
    this.db = db;
    this.key = key;
    // OpenSubtitles asks for the app's name and version here.
    this.userAgent = `Kino v${version}`;
  }

  /** Uses another API key from now on; null turns searching off. */
  setKey(key: string | null): void {
    this.key = key;
    this.session = null;
  }

  status(): { available: boolean; username: string | null; refused: boolean } {
    return { available: !!this.key, username: this.account()?.username ?? null, refused: this.refused };
  }

  /** Saves the admin's OpenSubtitles account after checking it signs in; null clears it. */
  async setAccount(account: { username: string; password: string } | null): Promise<void> {
    this.session = null;
    this.refused = false;
    if (!account) {
      this.db.prepare("DELETE FROM server_settings WHERE key = 'opensubtitles'").run();
      return;
    }
    await this.signIn(account);
    this.db.prepare("INSERT INTO server_settings (key, value) VALUES ('opensubtitles', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(account));
  }

  async search(target: SubtitleTarget, language: string): Promise<SubtitleResult[]> {
    const hash = target.file ? await movieHash(target.file) : null;
    // OpenSubtitles asks for parameters in alphabetical order and lower case, or it redirects.
    const params: Record<string, string> = { languages: language.toLowerCase() };
    if (hash) params.moviehash = hash;
    if (target.kind === 'episode') {
      if (target.tmdbId) params.parent_tmdb_id = String(target.tmdbId);
      else params.query = target.title.toLowerCase();
      if (target.season !== null) params.season_number = String(target.season);
      if (target.episode !== null) params.episode_number = String(target.episode);
      params.type = 'episode';
    } else {
      if (target.tmdbId) params.tmdb_id = String(target.tmdbId);
      else {
        params.query = target.title.toLowerCase();
        if (target.year) params.year = String(target.year);
      }
      params.type = 'movie';
    }
    const query = Object.keys(params).sort().map(name => `${name}=${encodeURIComponent(params[name]!)}`).join('&');
    const data = (await this.request('GET', `/subtitles?${query}`)) as { data?: unknown[] };
    const results: SubtitleResult[] = [];
    for (const entry of Array.isArray(data?.data) ? data.data : []) {
      const attributes = (entry as { attributes?: Record<string, unknown> }).attributes ?? {};
      const files = Array.isArray(attributes.files) ? (attributes.files as { file_id?: unknown }[]) : [];
      // Subtitles split across several CDs don't fit one video file.
      if (files.length !== 1 || !Number.isSafeInteger(files[0]!.file_id)) continue;
      results.push({
        fileId: files[0]!.file_id as number,
        language: typeof attributes.language === 'string' ? attributes.language.slice(0, 10) : language,
        release: typeof attributes.release === 'string' ? attributes.release.slice(0, 200) : '',
        downloads: Number(attributes.download_count) || 0,
        hearingImpaired: attributes.hearing_impaired === true,
        foreignPartsOnly: attributes.foreign_parts_only === true,
        trusted: attributes.from_trusted === true,
        machine: attributes.machine_translated === true || attributes.ai_translated === true,
        exactMatch: attributes.moviehash_match === true,
      });
    }
    // Exact file matches first, then what most people downloaded.
    return results.sort((a, b) => Number(b.exactMatch) - Number(a.exactMatch) || b.downloads - a.downloads).slice(0, 40);
  }

  /** Downloads one subtitle file as UTF-8 SRT. */
  async download(fileId: number): Promise<{ bytes: Uint8Array; fileName: string; remaining: number | null }> {
    const ticket = (await this.request('POST', '/download', { file_id: fileId })) as { link?: unknown; file_name?: unknown; remaining?: unknown };
    if (!isOpenSubtitlesLink(ticket?.link)) throw new OpenSubtitlesError(502, 'OpenSubtitles sent no download link.');
    let response: Response;
    try {
      response = await fetch(ticket.link, { headers: { 'User-Agent': this.userAgent }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    } catch {
      throw new OpenSubtitlesError(502, 'Couldn\'t reach OpenSubtitles to download.');
    }
    if (!response.ok) throw new OpenSubtitlesError(502, `OpenSubtitles download failed (HTTP ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new OpenSubtitlesError(502, 'That subtitle file is too large.');
    const remaining = Number.isFinite(ticket.remaining) ? (ticket.remaining as number) : null;
    return { bytes, fileName: typeof ticket.file_name === 'string' ? ticket.file_name.slice(0, 200) : 'subtitles.srt', remaining };
  }

  private account(): { username: string; password: string } | null {
    const row = this.db.prepare("SELECT value FROM server_settings WHERE key = 'opensubtitles'").get() as { value: string } | undefined;
    try {
      const value = row ? (JSON.parse(row.value) as { username?: unknown; password?: unknown }) : null;
      return value && typeof value.username === 'string' && typeof value.password === 'string' ? { username: value.username, password: value.password } : null;
    } catch {
      return null;
    }
  }

  private async signIn(account: { username: string; password: string }): Promise<{ token: string; base: string }> {
    const response = await this.send('POST', `${API}/login`, account, null);
    if (response.status === 401) {
      this.refused = true;
      throw new OpenSubtitlesError(400, 'OpenSubtitles didn\'t accept that username and password.');
    }
    const data = (await this.read(response)) as { token?: unknown; base_url?: unknown };
    if (typeof data?.token !== 'string') throw new OpenSubtitlesError(502, 'OpenSubtitles sign-in failed.');
    // Later requests go to the host the sign-in names (VIP accounts get their own), if it is OpenSubtitles'.
    const host = typeof data.base_url === 'string' && /^[\w.-]*opensubtitles\.(com|org)$/.test(data.base_url) ? data.base_url : 'api.opensubtitles.com';
    this.session = { token: data.token, base: `https://${host}/api/v1`, expires: Date.now() + TOKEN_LIFETIME_MS };
    return this.session;
  }

  /** A signed-in session when an account is set (and was not refused), else none: the key alone allows a few downloads a day. */
  private async currentSession(): Promise<{ token: string; base: string } | null> {
    if (this.session && this.session.expires > Date.now()) return this.session;
    const account = this.account();
    if (!account || this.refused) return null;
    return this.signIn(account);
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    if (!this.key) throw new OpenSubtitlesError(503, 'Searching OpenSubtitles needs an API key. See the README.');
    let session = await this.currentSession();
    let response = await this.send(method, `${session?.base ?? API}${path}`, body, session?.token ?? null);
    if (session && (response.status === 401 || (response.status === 500 && /invalid/i.test(await response.clone().text())))) {
      // The token ran out early: sign in once more.
      this.session = null;
      session = await this.currentSession();
      response = await this.send(method, `${session?.base ?? API}${path}`, body, session?.token ?? null);
    }
    if (response.status === 406 || response.status === 429) {
      const data = (await response.json().catch(() => null)) as { message?: unknown } | null;
      throw new OpenSubtitlesError(429, typeof data?.message === 'string' ? `OpenSubtitles: ${data.message.slice(0, 200)}` : 'OpenSubtitles download limit reached. Try again later.');
    }
    return this.read(response);
  }

  private async send(method: string, url: string, body: unknown, token: string | null): Promise<Response> {
    try {
      return await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          'Api-Key': this.key ?? '',
          'User-Agent': this.userAgent,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new OpenSubtitlesError(502, 'Couldn\'t reach OpenSubtitles.');
    }
  }

  private async read(response: Response): Promise<unknown> {
    if (!response.ok) throw new OpenSubtitlesError(502, `OpenSubtitles answered HTTP ${response.status}.`);
    const text = await response.text();
    if (text.length > 4 * 1024 * 1024) throw new OpenSubtitlesError(502, 'OpenSubtitles sent too much.');
    try {
      return JSON.parse(text);
    } catch {
      throw new OpenSubtitlesError(502, 'OpenSubtitles sent something that isn\'t JSON.');
    }
  }
}
