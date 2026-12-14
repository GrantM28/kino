/**
 * Intro and end-credits detection for TV episodes.
 *
 * After each scan, every season whose episodes changed is queued. For each
 * episode, ffmpeg decodes the default audio track of its first
 * {@link HEAD_SECONDS} and last {@link TAIL_SECONDS} to mono 8 kHz, and both
 * are fingerprinted (see `fingerprint.ts`) and cached against the file's
 * modification time, so a new episode costs one extraction rather than a
 * season's. Each episode is then compared with its neighbours: the longest
 * audio it shares with one of them near its start is its intro, and near its
 * end its credits. Episodes that share nothing get no marker; the player then
 * simply offers no skip.
 *
 * One season is analyzed at a time and fingerprinting gives way to requests.
 * While anyone is watching (see {@link MarkerService.busy}) it reads no files
 * at all, so it never competes with playback for the disk. ffmpeg gets an argument
 * array, a path from the database, and a `file`-only protocol whitelist.
 */
import { execFile } from 'node:child_process';
import { transaction, type Db } from './db.ts';
import { fingerprintAsync, fingerprintFromBuffer, fingerprintToBuffer, longestSharedRun, SAMPLE_RATE } from './fingerprint.ts';
import type { MediaInfo } from './probe.ts';
import { defaultAudioOrder } from './playback.ts';

/** How much of an episode's start is searched for its intro. */
export const HEAD_SECONDS = 600;
/** How much of an episode's end is searched for its credits. */
export const TAIL_SECONDS = 480;
const MIN_INTRO_SECONDS = 15;
const MAX_INTRO_SECONDS = 200;
const MIN_CREDITS_SECONDS = 15;
const TIMEOUT_MS = 10 * 60_000;

export interface Marker {
  start: number;
  end: number;
}

export interface Markers {
  intro?: Marker;
  credits?: Marker;
}

interface Episode {
  id: number;
  path: string;
  mtime: number | null;
  duration: number | null;
  info: MediaInfo | null;
  title: string;
}

interface Prints {
  head: Uint32Array;
  tail: Uint32Array;
  /** Where the tail fingerprint starts in the episode, in seconds. */
  tailStart: number;
}

/** ffmpeg arguments decoding `length` seconds from `start` of one audio track to raw mono 8 kHz samples. */
export function audioArgs(file: string, start: number, length: number, audioOrder: number): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
    ...(start > 0 ? ['-ss', start.toFixed(2)] : []), '-i', file, '-t', length.toFixed(2),
    '-map', `0:a:${audioOrder}`, '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1',
  ];
}

/** Where an episode's tail starts: the last {@link TAIL_SECONDS}, but never its first half. */
export function tailStart(duration: number): number {
  return Math.max(duration / 2, duration - TAIL_SECONDS);
}

/**
 * Picks each episode's intro and credits from fingerprints of a season, in
 * episode order. Each is compared with the episode before and after it (and
 * the ones two away if those share nothing), keeping the longest match.
 */
export function detectSeason(prints: (Prints & { duration: number } | null)[]): Markers[] {
  return prints.map((own, index) => {
    const markers: Markers = {};
    if (!own) return markers;
    for (const distance of [1, 2]) {
      for (const other of [prints[index - distance], prints[index + distance]]) {
        if (!other) continue;
        const intro = longestSharedRun(own.head, other.head, MIN_INTRO_SECONDS, MAX_INTRO_SECONDS);
        // An intro is in the first half of the episode, and a longer match beats a shorter one.
        if (intro && intro.a.end < own.duration / 2 && (!markers.intro || intro.a.end - intro.a.start > markers.intro.end - markers.intro.start)) markers.intro = intro.a;
        const credits = longestSharedRun(own.tail, other.tail, MIN_CREDITS_SECONDS);
        if (credits) {
          const found = { start: Math.round((own.tailStart + credits.a.start) * 100) / 100, end: Math.min(own.duration, Math.round((own.tailStart + credits.a.end) * 100) / 100) };
          if (!markers.credits || found.end - found.start > markers.credits.end - markers.credits.start) markers.credits = found;
        }
      }
      if (markers.intro && markers.credits) break;
    }
    return markers;
  });
}

/** How often a paused analysis checks whether playback has stopped. */
const BUSY_CHECK_MS = 5000;

export class MarkerService {
  /** Whether someone is watching now; analysis waits while this is true. Set by the app. */
  busy: () => boolean = () => false;
  private paused = false;
  private wake: (() => void) | null = null;
  private db: Db;
  private ffmpegPath: string;
  private enabled: boolean;
  private queue: string[] = [];
  private running = false;
  /** The season being listened to now, as `showId:season`. */
  private current: string | null = null;
  private stopped = false;
  private idleWaiters: (() => void)[] = [];

  constructor(db: Db, ffmpegPath: string, enabled: boolean) {
    this.db = db;
    this.ffmpegPath = ffmpegPath;
    this.enabled = enabled;
  }

  /** What intro detection is doing, for the admin dashboard. */
  /** Turns this background job on or off from now on. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) this.queueChanged();
  }

  activity(): { enabled: boolean; current: { show: string; season: number } | null; queued: number; paused: boolean } {
    let current = null;
    if (this.current) {
      const [showId, season] = this.current.split(':').map(Number) as [number, number];
      const row = this.db.prepare('SELECT title FROM items WHERE id = ?').get(showId) as { title: string } | undefined;
      current = { show: row?.title ?? 'A show', season };
    }
    return { enabled: this.enabled, current, queued: this.queue.length, paused: this.paused };
  }

  /** The intro and credits found for an episode. */
  markers(itemId: number): Markers {
    const rows = this.db.prepare('SELECT kind, start_at, end_at FROM markers WHERE item_id = ?').all(itemId) as { kind: 'intro' | 'credits'; start_at: number; end_at: number }[];
    return Object.fromEntries(rows.map(row => [row.kind, { start: row.start_at, end: row.end_at }]));
  }

  /** Queues every season whose episodes changed since it was last analyzed. */
  queueChanged(): void {
    if (!this.enabled || this.stopped) return;
    const seasons = this.db.prepare(`
      SELECT e.parent_id AS show_id, COALESCE(e.season, -1) AS season, group_concat(e.id || ':' || COALESCE(e.mtime, 0), ',') AS signature, COUNT(*) AS episodes
        FROM (SELECT * FROM items WHERE kind = 'episode' AND path IS NOT NULL ORDER BY id) e
       GROUP BY e.parent_id, COALESCE(e.season, -1)`).all() as { show_id: number; season: number; signature: string; episodes: number }[];
    const done = new Map((this.db.prepare('SELECT show_id, season, signature FROM marker_seasons').all() as { show_id: number; season: number; signature: string }[])
      .map(row => [`${row.show_id}:${row.season}`, row.signature]));
    for (const season of seasons) {
      const key = `${season.show_id}:${season.season}`;
      if (season.episodes < 2 || done.get(key) === season.signature || this.queue.includes(key)) continue;
      this.queue.push(key);
    }
    void this.drain();
  }

  /** Resolves when nothing is queued or running; used by tests and shutdown. */
  idle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  /** Stops taking work; the season being analyzed finishes. */
  stop(): void {
    this.stopped = true;
    this.queue = [];
    this.wake?.();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.queue.length && !this.stopped) {
      this.current = this.queue.shift()!;
      const [showId, season] = this.current.split(':').map(Number) as [number, number];
      try {
        await this.analyze(showId, season);
      } catch (error) {
        console.warn(`[markers] show ${showId} season ${season}: ${(error as Error).message}`);
      } finally {
        this.current = null;
      }
    }
    this.running = false;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private async analyze(showId: number, season: number): Promise<void> {
    const started = Date.now();
    const rows = this.db.prepare(`
      SELECT i.id, i.path, i.mtime, i.duration, i.media_info, i.title, s.title AS show_title FROM items i JOIN items s ON s.id = i.parent_id
       WHERE i.parent_id = ? AND COALESCE(i.season, -1) = ? AND i.kind = 'episode' AND i.path IS NOT NULL ORDER BY i.episode, i.id`)
      .all(showId, season) as { id: number; path: string; mtime: number | null; duration: number | null; media_info: string | null; title: string; show_title: string }[];
    const episodes: Episode[] = rows.map(row => {
      let info: MediaInfo | null = null;
      try {
        info = row.media_info ? (JSON.parse(row.media_info) as MediaInfo) : null;
      } catch {
        info = null;
      }
      return { id: row.id, path: row.path, mtime: row.mtime, duration: info?.duration ?? row.duration, info, title: row.title };
    });
    const prints: (Prints & { duration: number } | null)[] = [];
    for (const episode of episodes) {
      if (this.stopped) return;
      try {
        const found = await this.prints(episode);
        prints.push(found && { ...found, duration: episode.duration! });
      } catch (error) {
        console.warn(`[markers] ${episode.title}: ${(error as Error).message}`);
        prints.push(null);
      }
    }
    const results = detectSeason(prints);
    const signature = episodes.slice().sort((a, b) => a.id - b.id).map(episode => `${episode.id}:${episode.mtime ?? 0}`).join(',');
    transaction(this.db, () => {
      const remove = this.db.prepare('DELETE FROM markers WHERE item_id = ?');
      const insert = this.db.prepare('INSERT INTO markers (item_id, kind, start_at, end_at) VALUES (?, ?, ?, ?)');
      episodes.forEach((episode, index) => {
        remove.run(episode.id);
        const { intro, credits } = results[index]!;
        if (intro) insert.run(episode.id, 'intro', intro.start, intro.end);
        if (credits) insert.run(episode.id, 'credits', credits.start, credits.end);
      });
      this.db.prepare('INSERT INTO marker_seasons (show_id, season, signature) VALUES (?, ?, ?) ON CONFLICT (show_id, season) DO UPDATE SET signature = excluded.signature').run(showId, season, signature);
    });
    const intros = results.filter(result => result.intro).length;
    const credits = results.filter(result => result.credits).length;
    console.log(`[markers] ${rows[0]?.show_title ?? showId} season ${season}: intros in ${intros} and credits in ${credits} of ${episodes.length} episodes, in ${Math.round((Date.now() - started) / 1000)} s`);
  }

  /** Waits, reading nothing, until no one is watching (or the service stops). */
  private async whileBusy(): Promise<void> {
    while (!this.stopped && this.busy()) {
      this.paused = true;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, BUSY_CHECK_MS);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
    this.paused = false;
  }

  /** An episode's fingerprints, from the cache when its file has not changed. */
  private async prints(episode: Episode): Promise<Prints | null> {
    const audioOrder = episode.info ? defaultAudioOrder(episode.info) : null;
    if (audioOrder === null || !episode.duration || episode.duration < 2 * MIN_INTRO_SECONDS) return null;
    const cached = this.db.prepare('SELECT mtime, head, tail, tail_start FROM fingerprints WHERE item_id = ?').get(episode.id) as
      { mtime: number | null; head: Uint8Array; tail: Uint8Array; tail_start: number } | undefined;
    if (cached && cached.mtime === episode.mtime) return { head: fingerprintFromBuffer(cached.head), tail: fingerprintFromBuffer(cached.tail), tailStart: cached.tail_start };
    await this.whileBusy();
    if (this.stopped) return null;
    const tail = tailStart(episode.duration);
    const head = await fingerprintAsync(await this.decode(episode.path, 0, Math.min(HEAD_SECONDS, episode.duration / 2), audioOrder));
    const end = await fingerprintAsync(await this.decode(episode.path, tail, episode.duration - tail, audioOrder));
    this.db.prepare('INSERT INTO fingerprints (item_id, mtime, head, tail, tail_start) VALUES (?, ?, ?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET mtime = excluded.mtime, head = excluded.head, tail = excluded.tail, tail_start = excluded.tail_start')
      .run(episode.id, episode.mtime, fingerprintToBuffer(head), fingerprintToBuffer(end), tail);
    return { head, tail: end, tailStart: tail };
  }

  private decode(file: string, start: number, length: number, audioOrder: number): Promise<Int16Array> {
    const maxBuffer = Math.ceil(length + 5) * SAMPLE_RATE * 2;
    return new Promise((resolve, reject) => {
      execFile(this.ffmpegPath, audioArgs(file, start, length, audioOrder), { encoding: 'buffer', maxBuffer, timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
        if (error) {
          reject(new Error(String(error.message).split('\n').slice(-2).join(' ').slice(0, 300)));
          return;
        }
        // Copy into an aligned buffer: Node's may start at an odd offset.
        const bytes = stdout.length - (stdout.length % 2);
        const samples = new Int16Array(bytes / 2);
        new Uint8Array(samples.buffer).set(stdout.subarray(0, bytes));
        resolve(samples);
      });
    });
  }
}
