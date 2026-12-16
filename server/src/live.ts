/**
 * Live TV and DVR.
 *
 * Tuners (an HDHomeRun or an M3U playlist, see live-sources.ts) give
 * channels; their guide fills `programs`. Watching a channel starts one
 * ffmpeg that reads the tuner's stream and writes a rolling HLS playlist,
 * converted to H.264 and AAC (deinterlaced, as broadcast TV usually is) with
 * the same encoder as file conversions. Everyone watching a channel shares
 * that one stream, so it takes one tuner however many people watch; a
 * stream nobody has fetched for a while is stopped.
 *
 * Recordings copy the stream as it is to a file, from a minute before the
 * program to two minutes after. They win over live viewing: when every tuner
 * is busy, the stream that has been watched longest is stopped to free one.
 * Series rules record every showing of a title, or only new ones, with their
 * own padding, and can keep only the newest few or delete what's been watched.
 * A live stream keeps its last 30 minutes, so viewers can pause and rewind.
 *
 * Live TV is for unrestricted profiles: broadcast TV carries no ratings Kino
 * could check against a profile's limit.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { User } from './auth.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { type ImageExtension, outputExtension, reencodeImage } from './images.ts';
import {
  fetchText, type GuideProgram, hdhrBase, hdhrGuideUrl, parseHdhrDiscover, parseHdhrGuide, parseHdhrLineup, parseM3u, parseXmltv, MAX_GUIDE_BYTES, type SourceChannel,
} from './live-sources.ts';
import { encoderArgs, emptyFolder, type Transcoder } from './transcode.ts';

/** Short segments let a player start, and keep a cushion behind the live edge, sooner. */
const LIVE_SEGMENT_SECONDS = 2;
/**
 * Segments a stream has before players are told to start: a player sits a
 * few segments behind the newest, so starting with fewer only stalls at once.
 */
const READY_SEGMENTS = 3;
/** A stream nobody has fetched for this long is stopped. */
const IDLE_MS = 45_000;
const START_TIMEOUT_MS = 30_000;
const GUIDE_REFRESH_MS = 4 * 3600_000;
const GUIDE_DAYS = 2;
/** Minutes a recording starts early and ends late unless its rule says otherwise. */
const DEFAULT_START_EARLY = 1;
const DEFAULT_END_LATE = 2;
/** The longest padding a rule may ask for. */
const MAX_PADDING_MINUTES = 180;
/** How far back a live stream can be rewound. */
const REWIND_MINUTES = 30;
/** A watched recording that its rule deletes stays this long first, in case someone is still finishing it. */
const WATCHED_GRACE_MS = 24 * 3600_000;
const MAX_LOGO_BYTES = 2 << 20;

export interface TunerView {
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

export interface ProgramView {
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
  /** Set when this showing is scheduled to record (or recording). */
  recordingId: number | null;
}

export interface ChannelView {
  id: number;
  number: string;
  name: string;
  logo: string | null;
  group: string | null;
  hidden: boolean;
  /** One of the viewer's favorite channels. */
  favorite: boolean;
  now: ProgramView | null;
  next: ProgramView | null;
}

export interface RecordingView {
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

export interface RuleView {
  id: number;
  title: string;
  channelId: number | null;
  channelName: string | null;
  newOnly: boolean;
  upcoming: number;
  /** Minutes its recordings start early and end late. */
  startEarly: number;
  endLate: number;
  /** Keep only this many of its newest recordings (null: all). */
  keep: number | null;
  /** Delete its recordings a day after they've been watched. */
  deleteWatched: boolean;
}

export interface RuleSettings {
  startEarly?: number;
  endLate?: number;
  keep?: number | null;
  deleteWatched?: boolean;
}

interface StreamSession {
  id: string;
  /** A channel being watched live, or a recording being played back. */
  source: { channelId: number; tunerId: number } | { recordingId: number };
  dir: string;
  process: ChildProcess;
  lastAccess: number;
  startedAt: number;
  exited: boolean;
  error: string;
}

interface ActiveRecording {
  id: number;
  tunerId: number;
  process: ChildProcess;
}

/** Live TV is for unrestricted profiles; broadcast TV has no ratings to check. */
export function canUseLiveTv(user: User): boolean {
  return user.isAdmin || (!user.maxRating && !user.libraries && !user.kids);
}

export class LiveTvError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sniff(bytes: Uint8Array): ImageExtension | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png';
  if (Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP') return '.webp';
  return null;
}

/** Channel numbers sort as numbers: 2.1 before 10.1, and 5 before 5.1. */
export function channelSortKey(number: string): number {
  const match = /^(\d+)(?:[.-](\d+))?/.exec(number);
  return match ? Number(match[1]) + (match[2] ? Number(match[2]) / 1000 : 0) : 1e9;
}

/** A recording's file name: `Title/Title - S01E02 - Subtitle (2026-12-14 1900).ts`. */
export function recordingPath(dir: string, recording: { title: string; subtitle: string | null; season: number | null; episode: number | null; start: number }): string {
  const safe = (text: string) => text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120) || 'Recording';
  const date = new Date(recording.start);
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}`;
  const numbering = recording.season !== null && recording.episode !== null ? ` - S${String(recording.season).padStart(2, '0')}E${String(recording.episode).padStart(2, '0')}` : '';
  const subtitle = recording.subtitle ? ` - ${safe(recording.subtitle)}` : '';
  const title = safe(recording.title);
  return path.join(dir, title, `${title}${numbering}${subtitle} (${stamp}).ts`);
}

export class LiveTv {
  /** Called when a recording finishes with something recorded: for notifications. */
  onRecorded: ((recording: { id: number; title: string; subtitle: string | null }) => void) | null = null;

  private db: Db;
  private config: Config;
  private transcoder: Transcoder;
  private sessions = new Map<string, StreamSession>();
  private recording = new Map<number, ActiveRecording>();
  private timers: NodeJS.Timeout[] = [];
  private refreshing = new Set<number>();
  readonly streamDir: string;
  readonly logoDir: string;
  readonly recordingsDir: string;
  /** For tests: when "now" is. */
  now = () => Date.now();

  constructor(db: Db, config: Config, transcoder: Transcoder) {
    this.db = db;
    this.config = config;
    this.transcoder = transcoder;
    this.streamDir = path.join(config.transcodeDir, 'live');
    this.logoDir = path.join(config.dataDir, 'live-logos');
    this.recordingsDir = config.recordingsDir;
    emptyFolder(this.streamDir);
    // A recording cut off by a restart can't be resumed into the same file.
    db.prepare("UPDATE recordings SET status = 'failed', error = 'Kino was restarted during the recording.' WHERE status = 'recording'").run();
  }

  /** Starts the guide refreshes and the recording scheduler. */
  start(): void {
    const sweep = setInterval(() => this.sweep(), 10_000);
    const schedule = setInterval(() => void this.runSchedule(), 15_000);
    const guide = setInterval(() => void this.refreshAll(false), 15 * 60_000);
    for (const timer of [sweep, schedule, guide]) timer.unref();
    this.timers.push(sweep, schedule, guide);
    void this.refreshAll(false);
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    for (const session of this.sessions.values()) session.process.kill('SIGKILL');
    for (const active of this.recording.values()) active.process.kill('SIGINT');
    this.sessions.clear();
  }

  // ---- Tuners -----------------------------------------------------------------

  listTuners(): TunerView[] {
    const rows = this.db.prepare('SELECT t.*, (SELECT COUNT(*) FROM channels c WHERE c.tuner_id = t.id) AS channel_count FROM tuners t ORDER BY t.name').all() as {
      id: number; kind: 'hdhomerun' | 'm3u'; name: string; url: string; guide_url: string | null; tuner_count: number | null; channel_count: number;
      refreshed_at: number | null; guide_refreshed_at: number | null; error: string | null;
    }[];
    return rows.map(row => ({
      id: row.id, kind: row.kind, name: row.name, url: row.url, guideUrl: row.guide_url, tunerCount: row.tuner_count, channelCount: row.channel_count,
      refreshedAt: row.refreshed_at, guideRefreshedAt: row.guide_refreshed_at, error: row.error, inUse: this.inUse(row.id),
    }));
  }

  async addTuner(input: { kind: 'hdhomerun' | 'm3u'; url: string; guideUrl: string | null; name: string | null }): Promise<TunerView> {
    const name = input.name?.trim() || (input.kind === 'hdhomerun' ? 'HDHomeRun' : 'IPTV');
    const id = Number(this.db.prepare('INSERT INTO tuners (kind, name, url, guide_url, created_at) VALUES (?, ?, ?, ?, ?)').run(input.kind, name, input.url.trim(), input.guideUrl?.trim() || null, this.now()).lastInsertRowid);
    try {
      await this.refreshTuner(id, true);
    } catch (error) {
      this.db.prepare('DELETE FROM tuners WHERE id = ?').run(id);
      throw new LiveTvError(400, (error as Error).message);
    }
    return this.listTuners().find(tuner => tuner.id === id)!;
  }

  updateTuner(id: number, changes: { name?: string; guideUrl?: string | null }): void {
    if (changes.name !== undefined) this.db.prepare('UPDATE tuners SET name = ? WHERE id = ?').run(changes.name.trim() || 'Tuner', id);
    if (changes.guideUrl !== undefined) this.db.prepare('UPDATE tuners SET guide_url = ?, guide_refreshed_at = NULL WHERE id = ?').run(changes.guideUrl?.trim() || null, id);
  }

  removeTuner(id: number): void {
    for (const session of [...this.sessions.values()]) if ('tunerId' in session.source && session.source.tunerId === id) this.endSession(session);
    for (const active of this.recording.values()) if (active.tunerId === id) active.process.kill('SIGINT');
    this.db.prepare('DELETE FROM tuners WHERE id = ?').run(id);
  }

  /** Every tuner's channels and guide, when due (or all now with `force`). */
  async refreshAll(force: boolean): Promise<void> {
    const tuners = this.db.prepare('SELECT id, guide_refreshed_at FROM tuners').all() as { id: number; guide_refreshed_at: number | null }[];
    for (const tuner of tuners) {
      if (!force && tuner.guide_refreshed_at && this.now() - tuner.guide_refreshed_at < GUIDE_REFRESH_MS) continue;
      try {
        await this.refreshTuner(tuner.id, true);
      } catch (error) {
        console.warn(`[live] Tuner ${tuner.id}: ${(error as Error).message}`);
      }
    }
  }

  /** Reads a tuner's channels, then (with `guide`) its guide, then schedules what the rules ask for. */
  async refreshTuner(id: number, guide: boolean): Promise<void> {
    if (this.refreshing.has(id)) return;
    this.refreshing.add(id);
    try {
      const tuner = this.db.prepare('SELECT * FROM tuners WHERE id = ?').get(id) as { id: number; kind: 'hdhomerun' | 'm3u'; url: string; guide_url: string | null; device_auth: string | null } | undefined;
      if (!tuner) return;
      let channels: SourceChannel[];
      let guideUrl = tuner.guide_url;
      let deviceAuth: string | null = null;
      try {
        if (tuner.kind === 'hdhomerun') {
          const base = hdhrBase(tuner.url);
          const device = parseHdhrDiscover(JSON.parse(await fetchText(`${base}/discover.json`, 1 << 20, 10_000)), base);
          channels = parseHdhrLineup(JSON.parse(await fetchText(device.lineupUrl, 8 << 20, 20_000)));
          deviceAuth = device.deviceAuth;
          this.db.prepare('UPDATE tuners SET device_id = ?, device_auth = ?, tuner_count = ? WHERE id = ?').run(device.deviceId, device.deviceAuth, device.tunerCount, id);
        } else {
          const playlist = parseM3u(await fetchText(tuner.url));
          channels = playlist.channels;
          guideUrl ??= playlist.guideUrl;
        }
        if (!channels.length) throw new Error(tuner.kind === 'hdhomerun' ? 'The tuner has no channels yet. Run a channel scan on it first.' : 'The playlist has no channels.');
      } catch (error) {
        const message = error instanceof SyntaxError ? "The tuner's answer wasn't valid JSON." : (error as Error).message;
        this.db.prepare('UPDATE tuners SET error = ? WHERE id = ?').run(message, id);
        throw new Error(message);
      }
      this.saveChannels(id, channels);
      this.db.prepare('UPDATE tuners SET refreshed_at = ?, error = NULL WHERE id = ?').run(this.now(), id);
      if (!guide) return;
      try {
        let programs: GuideProgram[] = [];
        let logos = new Map<string, string>();
        if (guideUrl) {
          const parsed = parseXmltv(await fetchText(guideUrl, MAX_GUIDE_BYTES, 120_000), this.now() - 3600_000);
          programs = parsed.programs;
          this.matchGuideChannels(id, parsed.channels);
          for (const channel of parsed.channels) if (channel.icon) logos.set(channel.id, channel.icon);
        } else if (deviceAuth) {
          // SiliconDust's guide comes a few hours at a time.
          let from = this.now();
          for (let page = 0; page < 12 && from < this.now() + GUIDE_DAYS * 86_400_000; page++) {
            const parsed = parseHdhrGuide(JSON.parse(await fetchText(hdhrGuideUrl(deviceAuth, from), 8 << 20, 20_000)));
            if (!parsed.programs.length) break;
            programs.push(...parsed.programs);
            logos = new Map([...logos, ...parsed.logos]);
            from = Math.max(...parsed.programs.map(program => program.end));
          }
        }
        this.saveGuide(id, programs);
        await this.saveLogos(id, logos);
        this.db.prepare('UPDATE tuners SET guide_refreshed_at = ? WHERE id = ?').run(this.now(), id);
      } catch (error) {
        const message = `Guide: ${error instanceof SyntaxError ? "the guide service's answer wasn't valid." : (error as Error).message}`;
        this.db.prepare('UPDATE tuners SET error = ? WHERE id = ?').run(message, id);
      }
      this.applyRules();
    } finally {
      this.refreshing.delete(id);
    }
  }

  /** Keeps channel ids (and so hidden flags, logos and recordings) for channels that are still there. */
  private saveChannels(tunerId: number, channels: SourceChannel[]): void {
    const existing = new Map((this.db.prepare('SELECT id, number, name FROM channels WHERE tuner_id = ?').all(tunerId) as { id: number; number: string; name: string }[]).map(row => [`${row.number}\n${row.name}`, row.id]));
    const keep = new Set<number>();
    for (const channel of channels) {
      const key = `${channel.number}\n${channel.name}`;
      const id = existing.get(key);
      if (id) {
        this.db.prepare('UPDATE channels SET stream_url = ?, guide_id = ?, grp = ?, sort_key = ?, logo = COALESCE(logo, ?) WHERE id = ?').run(channel.streamUrl, channel.guideId, channel.group, channelSortKey(channel.number), channel.logo, id);
        keep.add(id);
      } else {
        const inserted = this.db.prepare('INSERT OR IGNORE INTO channels (tuner_id, number, name, stream_url, logo, guide_id, grp, sort_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(tunerId, channel.number, channel.name, channel.streamUrl, channel.logo, channel.guideId, channel.group, channelSortKey(channel.number));
        if (inserted.changes) keep.add(Number(inserted.lastInsertRowid));
        existing.set(key, Number(inserted.lastInsertRowid));
      }
    }
    for (const id of existing.values()) if (!keep.has(id)) this.db.prepare('DELETE FROM channels WHERE id = ?').run(id);
  }

  /** An HDHomeRun with an XMLTV guide: guide channels match by their display names (number or name). */
  private matchGuideChannels(tunerId: number, guideChannels: { id: string; names: string[] }[]): void {
    const channels = this.db.prepare('SELECT id, number, name, guide_id FROM channels WHERE tuner_id = ?').all(tunerId) as { id: number; number: string; name: string; guide_id: string | null }[];
    const ids = new Set(guideChannels.map(channel => channel.id));
    for (const channel of channels) {
      if (channel.guide_id && ids.has(channel.guide_id)) continue;
      const match = guideChannels.find(guide => guide.names.some(name => name === channel.number || name.toLowerCase() === channel.name.toLowerCase() || name.startsWith(`${channel.number} `)));
      if (match) this.db.prepare('UPDATE channels SET guide_id = ? WHERE id = ?').run(match.id, channel.id);
    }
  }

  private saveGuide(tunerId: number, programs: GuideProgram[]): void {
    const channels = this.db.prepare('SELECT id, number, name, guide_id FROM channels WHERE tuner_id = ?').all(tunerId) as { id: number; number: string; name: string; guide_id: string | null }[];
    const byKey = new Map<string, number>();
    for (const channel of channels) {
      for (const key of [channel.name, channel.number, channel.guide_id]) if (key && !byKey.has(key)) byKey.set(key, channel.id);
      if (channel.guide_id) byKey.set(channel.guide_id, channel.id);
    }
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO programs (channel_id, start, end, title, subtitle, description, category, season, episode, is_new) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.db.exec('BEGIN');
    try {
      // The new guide replaces what was there from now on; the past stays a little while for "what was on".
      const ids = channels.map(channel => channel.id);
      if (ids.length) this.db.prepare(`DELETE FROM programs WHERE channel_id IN (${ids.join(',')}) AND (start >= ? OR end < ?)`).run(this.now(), this.now() - 6 * 3600_000);
      for (const program of programs) {
        const channelId = byKey.get(program.channel);
        if (!channelId || program.end <= program.start) continue;
        insert.run(channelId, program.start, program.end, program.title.slice(0, 300), program.subtitle?.slice(0, 300) ?? null, program.description?.slice(0, 4000) ?? null, program.category?.slice(0, 80) ?? null, program.season, program.episode, program.isNew ? 1 : 0);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Channel logos, downloaded once and re-encoded, so browsers never load them from elsewhere. */
  private async saveLogos(tunerId: number, guideLogos: Map<string, string>): Promise<void> {
    if (!this.config.ffmpegPath) return;
    fs.mkdirSync(this.logoDir, { recursive: true });
    const channels = this.db.prepare('SELECT id, number, guide_id, logo FROM channels WHERE tuner_id = ?').all(tunerId) as { id: number; number: string; guide_id: string | null; logo: string | null }[];
    const have = new Set(fs.readdirSync(this.logoDir));
    for (const channel of channels) {
      const url = channel.logo && /^https?:\/\//i.test(channel.logo) ? channel.logo : (guideLogos.get(channel.guide_id ?? '') ?? guideLogos.get(channel.number) ?? null);
      if (!url || [...have].some(name => name.startsWith(`channel-${channel.id}.`))) continue;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        const kind = bytes.length <= MAX_LOGO_BYTES ? sniff(bytes) : null;
        if (!kind) continue;
        const name = `channel-${channel.id}${outputExtension(kind)}`;
        const out = path.join(this.logoDir, name);
        if (!(await reencodeImage(this.config.ffmpegPath, kind, bytes, out))) continue;
        const hash = createHash('sha256').update(fs.readFileSync(out)).digest('hex').slice(0, 12);
        const final = `channel-${channel.id}.${hash}${outputExtension(kind)}`;
        fs.renameSync(out, path.join(this.logoDir, final));
        have.add(final);
      } catch {
        // A missing logo only means the channel shows its number.
      }
    }
  }

  private logoFor(channelId: number, files: string[]): string | null {
    const file = files.find(name => name.startsWith(`channel-${channelId}.`));
    return file ? `/api/live/logos/${file}` : null;
  }

  // ---- Channels and the guide ---------------------------------------------------

  channels(includeHidden = false, userId: number | null = null): ChannelView[] {
    const now = this.now();
    const rows = this.db.prepare(`SELECT id, number, name, grp, hidden FROM channels ${includeHidden ? '' : 'WHERE hidden = 0'} ORDER BY sort_key, number, name`).all() as { id: number; number: string; name: string; grp: string | null; hidden: number }[];
    const current = this.programs(now, now + 1, rows.map(row => row.id));
    const upcoming = this.db.prepare('SELECT channel_id, MIN(start) AS start FROM programs WHERE start > ? GROUP BY channel_id').all(now) as { channel_id: number; start: number }[];
    const nextStart = new Map(upcoming.map(row => [row.channel_id, row.start]));
    const logos = fs.existsSync(this.logoDir) ? fs.readdirSync(this.logoDir) : [];
    const favorites = new Set(userId === null ? [] : (this.db.prepare('SELECT channel_id FROM channel_favorites WHERE user_id = ?').all(userId) as { channel_id: number }[]).map(row => row.channel_id));
    return rows.map(row => {
      const start = nextStart.get(row.id);
      const next = start ? this.programs(start, start + 1, [row.id]).find(program => program.start === start) ?? null : null;
      return {
        id: row.id, number: row.number, name: row.name, group: row.grp, hidden: row.hidden === 1, logo: this.logoFor(row.id, logos), favorite: favorites.has(row.id),
        now: current.find(program => program.channelId === row.id) ?? null, next,
      };
    });
  }

  /** A viewer's favorite channels, which the guide can show alone. */
  setFavorite(userId: number, channelId: number, favorite: boolean): void {
    if (!this.db.prepare('SELECT 1 FROM channels WHERE id = ?').get(channelId)) throw new LiveTvError(404, 'Channel not found.');
    if (favorite) this.db.prepare('INSERT OR IGNORE INTO channel_favorites (user_id, channel_id) VALUES (?, ?)').run(userId, channelId);
    else this.db.prepare('DELETE FROM channel_favorites WHERE user_id = ? AND channel_id = ?').run(userId, channelId);
  }

  setHidden(channelId: number, hidden: boolean): void {
    this.db.prepare('UPDATE channels SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, channelId);
  }

  /** Programs overlapping `from`–`to`, on the given channels (or all). */
  programs(from: number, to: number, channelIds?: number[]): ProgramView[] {
    const filter = channelIds ? (channelIds.length ? ` AND p.channel_id IN (${channelIds.filter(Number.isSafeInteger).join(',')})` : ' AND 0') : '';
    return (this.db.prepare(
      `SELECT p.*, (SELECT r.id FROM recordings r WHERE r.channel_id = p.channel_id AND r.start = p.start AND r.status IN ('scheduled', 'recording')) AS recording_id
       FROM programs p WHERE p.end > ? AND p.start < ?${filter} ORDER BY p.channel_id, p.start`,
    ).all(from, to) as { channel_id: number; start: number; end: number; title: string; subtitle: string | null; description: string | null; category: string | null; season: number | null; episode: number | null; is_new: number; recording_id: number | null }[]).map(row => ({
      channelId: row.channel_id, start: row.start, end: row.end, title: row.title, subtitle: row.subtitle, description: row.description, category: row.category,
      season: row.season, episode: row.episode, isNew: row.is_new === 1, recordingId: row.recording_id,
    }));
  }

  /** Programs whose title matches, from now on: for the guide's search. */
  searchGuide(query: string, limit = 50): ProgramView[] {
    const like = `%${query.replace(/[%_\\]/g, match => `\\${match}`)}%`;
    const rows = this.db.prepare("SELECT channel_id, start FROM programs WHERE end > ? AND (title LIKE ? ESCAPE '\\' OR subtitle LIKE ? ESCAPE '\\') ORDER BY start LIMIT ?").all(this.now(), like, like, limit) as { channel_id: number; start: number }[];
    return rows.flatMap(row => this.programs(row.start, row.start + 1, [row.channel_id]).filter(program => program.start === row.start));
  }

  // ---- Streams ---------------------------------------------------------------------

  /** How many of a tuner's streams are in use, by viewers and recordings. */
  private inUse(tunerId: number): number {
    let count = 0;
    for (const session of this.sessions.values()) if ('tunerId' in session.source && session.source.tunerId === tunerId && !session.exited) count++;
    for (const active of this.recording.values()) if (active.tunerId === tunerId) count++;
    return count;
  }

  private tunerLimit(tunerId: number): number | null {
    return (this.db.prepare('SELECT tuner_count FROM tuners WHERE id = ?').get(tunerId) as { tuner_count: number | null } | undefined)?.tuner_count ?? null;
  }

  /** Frees a tuner for a recording by stopping the live stream watched longest. */
  private freeTuner(tunerId: number): boolean {
    const live = [...this.sessions.values()].filter(session => 'tunerId' in session.source && session.source.tunerId === tunerId).sort((a, b) => a.startedAt - b.startedAt);
    if (!live.length) return false;
    this.endSession(live[0]!);
    return true;
  }

  /** Starts (or joins) the stream of a channel; resolves once its playlist exists. */
  async watch(channelId: number): Promise<{ sessionId: string; playlist: string }> {
    const channel = this.db.prepare('SELECT c.id, c.tuner_id, c.stream_url, c.name FROM channels c WHERE c.id = ?').get(channelId) as { id: number; tuner_id: number; stream_url: string; name: string } | undefined;
    if (!channel) throw new LiveTvError(404, 'Channel not found.');
    const shared = [...this.sessions.values()].find(session => 'channelId' in session.source && session.source.channelId === channelId && !session.exited);
    if (shared) {
      shared.lastAccess = this.now();
      await this.ready(shared);
      return { sessionId: shared.id, playlist: `/api/live/sessions/${shared.id}/live.m3u8` };
    }
    const limit = this.tunerLimit(channel.tuner_id);
    if (limit !== null && this.inUse(channel.tuner_id) >= limit) throw new LiveTvError(409, `All ${limit} tuners are in use. Stop watching something else, or wait for a recording to finish.`);
    const session = await this.startStream({ channelId, tunerId: channel.tuner_id }, channel.stream_url, true);
    return { sessionId: session.id, playlist: `/api/live/sessions/${session.id}/live.m3u8` };
  }

  /** Plays a finished (or still running) recording, converted for the browser. */
  async playRecording(recordingId: number): Promise<{ sessionId: string; playlist: string }> {
    const row = this.db.prepare("SELECT path FROM recordings WHERE id = ? AND status IN ('done', 'recording', 'failed') AND path IS NOT NULL").get(recordingId) as { path: string } | undefined;
    if (!row || !fs.existsSync(row.path)) throw new LiveTvError(404, 'That recording has no file.');
    const session = await this.startStream({ recordingId }, row.path, false);
    return { sessionId: session.id, playlist: `/api/live/sessions/${session.id}/live.m3u8` };
  }

  private async startStream(source: StreamSession['source'], input: string, live: boolean): Promise<StreamSession> {
    const info = await this.transcoder.detect();
    if (!info.encoder) throw new LiveTvError(503, "ffmpeg isn't available on the server, so live TV can't play.");
    const id = randomBytes(12).toString('hex');
    const dir = path.join(this.streamDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const process = spawn(this.config.ffmpegPath, liveArgs({ encoder: info.encoder, renderDevice: this.config.renderDevice, input, dir, live }), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const session: StreamSession = { id, source, dir, process, lastAccess: this.now(), startedAt: this.now(), exited: false, error: '' };
    process.stderr?.on('data', (chunk: Buffer) => {
      session.error = (session.error + chunk.toString()).slice(-2000);
    });
    process.on('error', error => {
      session.exited = true;
      session.error ||= error.message;
    });
    process.on('exit', () => {
      session.exited = true;
    });
    this.sessions.set(id, session);
    await this.ready(session);
    return session;
  }

  /** Waits for a stream's playlist to have enough segments to play without stalling. */
  private async ready(session: StreamSession): Promise<void> {
    const playlist = path.join(session.dir, 'live.m3u8');
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const segments = fs.existsSync(playlist) ? segmentCount(fs.readFileSync(playlist, 'utf8')) : 0;
      if (segments >= READY_SEGMENTS) return;
      if (session.exited) {
        // A short recording can finish with fewer segments than a live stream waits for.
        if (segments > 0 && !session.error.trim()) return;
        this.endSession(session);
        const reason = session.error.trim().split('\n').at(-1) ?? '';
        throw new LiveTvError(502, `The channel didn't start${reason ? `: ${reason}` : '.'}`);
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    this.endSession(session);
    throw new LiveTvError(504, "The channel didn't start in time. The tuner may have no signal on it.");
  }

  /** A file of a stream, for its HLS player; touching it keeps the stream going. */
  streamFile(sessionId: string, name: string): string | null {
    const session = this.sessions.get(sessionId);
    if (!session || !/^(live\.m3u8|seg\d{1,7}\.ts)$/.test(name)) return null;
    session.lastAccess = this.now();
    const file = path.join(session.dir, name);
    return fs.existsSync(file) ? file : null;
  }

  stopStream(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) this.endSession(session);
  }

  private endSession(session: StreamSession): void {
    this.sessions.delete(session.id);
    if (!session.exited) session.process.kill('SIGKILL');
    setTimeout(() => fs.rmSync(session.dir, { recursive: true, force: true }), 1000).unref();
  }

  private sweep(): void {
    const now = this.now();
    for (const session of [...this.sessions.values()]) if (now - session.lastAccess > IDLE_MS) this.endSession(session);
  }

  /** What's streaming now, for the admin dashboard. */
  activity(): { channels: number; recordings: number } {
    return { channels: [...this.sessions.values()].filter(session => 'channelId' in session.source).length, recordings: this.recording.size };
  }

  // ---- Recordings ------------------------------------------------------------------

  recordings(): RecordingView[] {
    return (this.db.prepare("SELECT * FROM recordings WHERE status != 'cancelled' ORDER BY CASE WHEN status IN ('scheduled', 'recording') THEN 0 ELSE 1 END, CASE WHEN status IN ('scheduled', 'recording') THEN start ELSE -start END LIMIT 500").all() as {
      id: number; channel_id: number | null; channel_name: string; rule_id: number | null; title: string; subtitle: string | null; description: string | null; season: number | null; episode: number | null;
      start: number; end: number; status: RecordingView['status']; size: number | null; error: string | null; start_early: number | null; end_late: number | null; watched_at: number | null;
    }[]).map(row => ({
      id: row.id, channelId: row.channel_id, channelName: row.channel_name, ruleId: row.rule_id, title: row.title, subtitle: row.subtitle, description: row.description,
      season: row.season, episode: row.episode, start: row.start, end: row.end, status: row.status, size: row.size, error: row.error,
      startEarly: row.start_early ?? DEFAULT_START_EARLY, endLate: row.end_late ?? DEFAULT_END_LATE, watched: row.watched_at !== null,
    }));
  }

  /** Marks a recording watched, for rules that delete what's been watched. */
  markWatched(id: number): void {
    if (!this.db.prepare('UPDATE recordings SET watched_at = COALESCE(watched_at, ?) WHERE id = ?').run(this.now(), id).changes) throw new LiveTvError(404, 'Recording not found.');
  }

  /**
   * Deletes what rules no longer want: beyond the newest `keep` finished
   * recordings of a rule, and, for rules that say so, ones watched over a day ago.
   */
  cleanUp(): void {
    const rules = this.db.prepare('SELECT id, keep, delete_watched FROM recording_rules WHERE keep IS NOT NULL OR delete_watched = 1').all() as { id: number; keep: number | null; delete_watched: number }[];
    for (const rule of rules) {
      const extra = rule.keep === null ? [] : this.db.prepare("SELECT id FROM recordings WHERE rule_id = ? AND status = 'done' ORDER BY start DESC LIMIT -1 OFFSET ?").all(rule.id, rule.keep) as { id: number }[];
      const watched = rule.delete_watched ? this.db.prepare("SELECT id FROM recordings WHERE rule_id = ? AND status = 'done' AND watched_at IS NOT NULL AND watched_at < ?").all(rule.id, this.now() - WATCHED_GRACE_MS) as { id: number }[] : [];
      for (const { id } of [...extra, ...watched]) {
        // One being played back right now waits for the next round.
        if ([...this.sessions.values()].some(session => 'recordingId' in session.source && session.source.recordingId === id)) continue;
        try {
          this.removeRecording(id);
          console.log(`[live] Recording ${id} deleted by its rule's clean-up.`);
        } catch {
          // Already gone.
        }
      }
    }
  }

  /** Schedules one showing. */
  schedule(channelId: number, start: number, userId: number | null, ruleId: number | null = null): number {
    const program = this.db.prepare('SELECT p.*, c.name AS channel_name FROM programs p JOIN channels c ON c.id = p.channel_id WHERE p.channel_id = ? AND p.start = ?').get(channelId, start) as
      ({ title: string; subtitle: string | null; description: string | null; season: number | null; episode: number | null; end: number; channel_name: string }) | undefined;
    if (!program) throw new LiveTvError(404, "That showing isn't in the guide.");
    if (program.end < this.now()) throw new LiveTvError(400, 'That showing has already ended.');
    const existing = this.db.prepare("SELECT id FROM recordings WHERE channel_id = ? AND start = ? AND status IN ('scheduled', 'recording')").get(channelId, start) as { id: number } | undefined;
    if (existing) return existing.id;
    const rule = ruleId === null ? undefined : this.db.prepare('SELECT start_early, end_late FROM recording_rules WHERE id = ?').get(ruleId) as { start_early: number | null; end_late: number | null } | undefined;
    return Number(this.db.prepare(
      "INSERT INTO recordings (channel_id, channel_name, rule_id, title, subtitle, description, season, episode, start, end, status, created_by, created_at, start_early, end_late) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)",
    ).run(channelId, program.channel_name, ruleId, program.title, program.subtitle, program.description, program.season, program.episode, start, program.end, userId, this.now(), rule?.start_early ?? null, rule?.end_late ?? null).lastInsertRowid);
  }

  /** Cancels a scheduled recording, stops one in progress (keeping what it has), or deletes a finished one and its file. */
  removeRecording(id: number): void {
    const row = this.db.prepare('SELECT status, path FROM recordings WHERE id = ?').get(id) as { status: string; path: string | null } | undefined;
    if (!row) throw new LiveTvError(404, 'Recording not found.');
    if (row.status === 'scheduled') {
      this.db.prepare("UPDATE recordings SET status = 'cancelled' WHERE id = ?").run(id);
      return;
    }
    if (row.status === 'recording') {
      // Stopped early: it finishes as done with what it has.
      this.db.prepare('UPDATE recordings SET end = ? WHERE id = ?').run(this.now(), id);
      this.recording.get(id)?.process.kill('SIGINT');
      return;
    }
    if (row.path && path.resolve(row.path).startsWith(path.resolve(this.recordingsDir) + path.sep)) {
      fs.rmSync(row.path, { force: true });
      // An empty show folder goes too.
      const folder = path.dirname(row.path);
      if (fs.existsSync(folder) && !fs.readdirSync(folder).length) fs.rmdirSync(folder);
    }
    this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id);
  }

  rules(): RuleView[] {
    return (this.db.prepare(
      `SELECT r.id, r.title, r.channel_id, c.name AS channel_name, r.new_only, r.start_early, r.end_late, r.keep, r.delete_watched,
         (SELECT COUNT(*) FROM recordings x WHERE x.rule_id = r.id AND x.status = 'scheduled') AS upcoming
       FROM recording_rules r LEFT JOIN channels c ON c.id = r.channel_id ORDER BY r.title`,
    ).all() as { id: number; title: string; channel_id: number | null; channel_name: string | null; new_only: number; upcoming: number; start_early: number | null; end_late: number | null; keep: number | null; delete_watched: number }[]).map(row => ({
      id: row.id, title: row.title, channelId: row.channel_id, channelName: row.channel_name, newOnly: row.new_only === 1, upcoming: row.upcoming,
      startEarly: row.start_early ?? DEFAULT_START_EARLY, endLate: row.end_late ?? DEFAULT_END_LATE, keep: row.keep, deleteWatched: row.delete_watched === 1,
    }));
  }

  /** Changes a rule's padding (which its scheduled showings follow) and clean-up. */
  updateRule(id: number, settings: RuleSettings): void {
    const minutes = (value: number | undefined) => {
      if (value === undefined) return undefined;
      if (!Number.isInteger(value) || value < 0 || value > MAX_PADDING_MINUTES) throw new LiveTvError(400, `Padding is 0 to ${MAX_PADDING_MINUTES} minutes.`);
      return value;
    };
    const startEarly = minutes(settings.startEarly);
    const endLate = minutes(settings.endLate);
    if (settings.keep !== undefined && settings.keep !== null && (!Number.isInteger(settings.keep) || settings.keep < 1 || settings.keep > 1000)) throw new LiveTvError(400, 'Keep 1 to 1000 recordings, or all of them.');
    if (!this.db.prepare('SELECT 1 FROM recording_rules WHERE id = ?').get(id)) throw new LiveTvError(404, 'Rule not found.');
    if (startEarly !== undefined) this.db.prepare('UPDATE recording_rules SET start_early = ? WHERE id = ?').run(startEarly, id);
    if (endLate !== undefined) this.db.prepare('UPDATE recording_rules SET end_late = ? WHERE id = ?').run(endLate, id);
    if (settings.keep !== undefined) this.db.prepare('UPDATE recording_rules SET keep = ? WHERE id = ?').run(settings.keep, id);
    if (settings.deleteWatched !== undefined) this.db.prepare('UPDATE recording_rules SET delete_watched = ? WHERE id = ?').run(settings.deleteWatched ? 1 : 0, id);
    this.db.prepare("UPDATE recordings SET start_early = (SELECT start_early FROM recording_rules WHERE id = ?), end_late = (SELECT end_late FROM recording_rules WHERE id = ?) WHERE rule_id = ? AND status = 'scheduled'").run(id, id, id);
    this.cleanUp();
  }

  addRule(title: string, channelId: number | null, newOnly: boolean, userId: number): number {
    const id = Number(this.db.prepare('INSERT INTO recording_rules (title, channel_id, new_only, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(title.trim(), channelId, newOnly ? 1 : 0, userId, this.now()).lastInsertRowid);
    this.applyRules();
    return id;
  }

  /** Deletes a rule and the showings it scheduled that haven't started. */
  removeRule(id: number): void {
    this.db.prepare("UPDATE recordings SET status = 'cancelled' WHERE rule_id = ? AND status = 'scheduled'").run(id);
    this.db.prepare('DELETE FROM recording_rules WHERE id = ?').run(id);
  }

  /**
   * Schedules every upcoming showing a rule asks for, skipping an episode
   * already recorded or scheduled (same title and episode title, or numbers).
   */
  applyRules(): void {
    const rules = this.db.prepare('SELECT id, title, channel_id, new_only, created_by FROM recording_rules').all() as { id: number; title: string; channel_id: number | null; new_only: number; created_by: number | null }[];
    for (const rule of rules) {
      const showings = this.db.prepare(
        `SELECT channel_id, start, subtitle, season, episode FROM programs WHERE title = ? COLLATE NOCASE AND start > ?${rule.channel_id ? ' AND channel_id = ?' : ''}${rule.new_only ? ' AND is_new = 1' : ''} ORDER BY start`,
      ).all(...[rule.title, this.now(), ...(rule.channel_id ? [rule.channel_id] : [])]) as { channel_id: number; start: number; subtitle: string | null; season: number | null; episode: number | null }[];
      for (const showing of showings) {
        const duplicate = (showing.subtitle || showing.episode !== null) && this.db.prepare(
          `SELECT 1 FROM recordings WHERE title = ? COLLATE NOCASE AND status IN ('scheduled', 'recording', 'done')
             AND ((? IS NOT NULL AND subtitle = ?) OR (? IS NOT NULL AND season IS ? AND episode = ?))`,
        ).get(rule.title, showing.subtitle, showing.subtitle, showing.episode, showing.season, showing.episode);
        if (duplicate) continue;
        try {
          this.schedule(showing.channel_id, showing.start, rule.created_by, rule.id);
        } catch {
          // A showing that vanished from the guide meanwhile.
        }
      }
    }
  }

  /** Starts recordings that are due and finishes ones that are over. */
  async runSchedule(): Promise<void> {
    const now = this.now();
    const due = this.db.prepare(
      `SELECT r.id, r.channel_id, r.title, r.subtitle, r.season, r.episode, r.start, r.end, COALESCE(r.end_late, ?) AS end_late, c.stream_url, c.tuner_id
       FROM recordings r JOIN channels c ON c.id = r.channel_id
       WHERE r.status = 'scheduled' AND r.start - COALESCE(r.start_early, ?) * 60000 <= ? AND r.end > ? ORDER BY r.start`,
    ).all(DEFAULT_END_LATE, DEFAULT_START_EARLY, now, now) as {
      id: number; channel_id: number; title: string; subtitle: string | null; season: number | null; episode: number | null; start: number; end: number; end_late: number; stream_url: string; tuner_id: number;
    }[];
    for (const recording of due) {
      const limit = this.tunerLimit(recording.tuner_id);
      if (limit !== null && this.inUse(recording.tuner_id) >= limit && !this.freeTuner(recording.tuner_id)) {
        this.db.prepare("UPDATE recordings SET status = 'failed', error = 'Every tuner was busy recording something else.' WHERE id = ?").run(recording.id);
        continue;
      }
      this.startRecording(recording);
    }
    // Showings that were never started (the server was off) are marked missed.
    this.db.prepare("UPDATE recordings SET status = 'failed', error = 'Kino wasn''t running when this was on.' WHERE status = 'scheduled' AND end <= ?").run(now);
    this.cleanUp();
  }

  private startRecording(recording: { id: number; title: string; subtitle: string | null; season: number | null; episode: number | null; start: number; end: number; end_late: number; stream_url: string; tuner_id: number }): void {
    const file = recordingPath(this.recordingsDir, recording);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const seconds = Math.max(10, Math.ceil((recording.end + recording.end_late * 60_000 - this.now()) / 1000));
    const process = spawn(this.config.ffmpegPath, recordArgs(recording.stream_url, file, seconds), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let errors = '';
    process.stderr?.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-1000);
    });
    this.recording.set(recording.id, { id: recording.id, tunerId: recording.tuner_id, process });
    this.db.prepare("UPDATE recordings SET status = 'recording', path = ?, error = NULL WHERE id = ?").run(file, recording.id);
    const finish = () => {
      if (!this.recording.has(recording.id)) return;
      this.recording.delete(recording.id);
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      const ok = size > 0;
      this.db.prepare('UPDATE recordings SET status = ?, size = ?, error = ? WHERE id = ?').run(ok ? 'done' : 'failed', size || null, ok ? null : errors.trim().split('\n').at(-1) || 'Nothing was recorded.', recording.id);
      console.log(`[live] Recording ${recording.id} (${recording.title}) ${ok ? `finished, ${Math.round(size / 1048576)} MB` : 'failed'}.`);
      if (ok) this.onRecorded?.({ id: recording.id, title: recording.title, subtitle: recording.subtitle });
    };
    process.on('exit', finish);
    process.on('error', error => {
      errors += error.message;
      finish();
    });
  }

  /** The file of a finished recording, for downloading. */
  recordingFile(id: number): string | null {
    const row = this.db.prepare("SELECT path FROM recordings WHERE id = ? AND status = 'done'").get(id) as { path: string | null } | undefined;
    return row?.path && fs.existsSync(row.path) ? row.path : null;
  }
}

/**
 * The protocols ffmpeg may open. A network stream gets no `file`, so a
 * playlist from elsewhere can't point it at files on the server.
 */
function protocols(network: boolean): string {
  return network ? 'http,https,tcp,tls,crypto,udp,rtp,rtsp,rtmp' : 'file,crypto';
}

/** How many segments an HLS playlist lists. */
export function segmentCount(playlist: string): number {
  return playlist.split('\n').filter(line => line.trim().endsWith('.ts')).length;
}

/** ffmpeg for a live channel (or a recording played back): H.264 and AAC in HLS, deinterlaced and at most 1080p. */
export function liveArgs(options: { encoder: Parameters<typeof encoderArgs>[0]; renderDevice: string; input: string; dir: string; live: boolean }): string[] {
  const { input, video } = encoderArgs(options.encoder, { height: 1080, videoBitrate: 8_000_000 }, options.renderDevice, 1080);
  const filters = video.indexOf('-vf');
  // Broadcast TV is mostly interlaced; yadif only touches frames marked so. Never upscale a 720p channel.
  video[filters + 1] = `yadif=deint=interlaced,${video[filters + 1]!.replace('scale=-2:1080', "scale=-2:'min(1080,ih)'")}`;
  // A live channel has to be converted as fast as it arrives, so the CPU encoder gets a lighter preset than for files.
  const preset = video.indexOf('-preset');
  if (options.live && video.includes('libx264') && preset >= 0) video[preset + 1] = 'superfast';
  const network = /^(https?|rtmp|rtsp|udp|rtp):\/\//i.test(options.input);
  const http = /^https?:\/\//i.test(options.input);
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-protocol_whitelist', protocols(network),
    ...input,
    ...(http ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'] : []),
    '-fflags', '+genpts+discardcorrupt',
    '-i', options.input,
    '-map', '0:v:0?', '-map', '0:a:0?',
    ...video, '-force_key_frames', `expr:gte(t,n_forced*${LIVE_SEGMENT_SECONDS})`,
    // Broadcasts skip and jump in time; resampling to the clock keeps the sound in step instead of stalling the player.
    '-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-af', 'aresample=async=1:first_pts=0',
    '-sn', '-dn', '-map_metadata', '-1', '-max_muxing_queue_size', '2048',
    '-f', 'hls', '-hls_time', String(LIVE_SEGMENT_SECONDS),
    ...(options.live
      // The playlist keeps the last half hour, so a viewer can pause or rewind that far.
      ? ['-hls_list_size', String(REWIND_MINUTES * 60 / LIVE_SEGMENT_SECONDS), '-hls_flags', 'delete_segments+independent_segments+temp_file+omit_endlist']
      : ['-hls_list_size', '0', '-hls_playlist_type', 'event', '-hls_flags', 'independent_segments+temp_file']),
    '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', path.join(options.dir, 'seg%d.ts'),
    path.join(options.dir, 'live.m3u8'),
  ];
}

/** ffmpeg for a recording: the stream copied as it is, for `seconds`. */
export function recordArgs(input: string, file: string, seconds: number): string[] {
  const network = /^(https?|rtmp|rtsp|udp|rtp):\/\//i.test(input);
  const http = /^https?:\/\//i.test(input);
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-protocol_whitelist', protocols(network),
    ...(http ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '10'] : []),
    '-fflags', '+genpts+discardcorrupt',
    '-i', input, '-t', String(seconds),
    '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-f', 'mpegts', '-y', file,
  ];
}
