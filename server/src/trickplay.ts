/**
 * Seek-bar preview thumbnails ("trickplay").
 *
 * The first time a title is played, ffmpeg draws one small frame every
 * {@link INTERVAL_SECONDS} seconds into JPEG sprite sheets of
 * {@link COLUMNS}×{@link ROWS} tiles, and a manifest describing them. The
 * player then shows the right tile above the seek bar, with no request per
 * hover. Generation decodes key frames only (`-skip_frame nokey`), so it costs
 * a fraction of a full decode, and only one runs at a time, so a library being
 * browsed can't swamp the server. Results are cached per file version (path
 * and modification time) and regenerated when the file changes.
 *
 * As with conversion, ffmpeg gets an argument array, a path from the database,
 * and a `file`-only protocol whitelist.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayableFile } from './catalog.ts';

export const INTERVAL_SECONDS = 10;
export const TILE_WIDTH = 240;
export const COLUMNS = 10;
export const ROWS = 10;
const TIMEOUT_MS = 30 * 60_000;

export interface TrickplayManifest {
  interval: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
  sheets: number;
  count: number;
}

/** The tile height for a source, keeping its aspect ratio and an even number of pixels. */
export function tileHeight(width: number | undefined, height: number | undefined): number {
  if (!width || !height) return 136;
  return Math.max(2, Math.round((TILE_WIDTH * height) / width / 2) * 2);
}

export function trickplayArgs(file: string, outPattern: string, height: number): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-skip_frame', 'nokey', '-i', file,
    '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `fps=1/${INTERVAL_SECONDS},scale=${TILE_WIDTH}:${height},tile=${COLUMNS}x${ROWS}`,
    '-fps_mode', 'vfr', '-q:v', '5', '-threads', '2', '-y', outPattern,
  ];
}

export class TrickplayService {
  private root: string;
  private ffmpegPath: string;
  private enabled: boolean;
  private queue: PlayableFile[] = [];
  private running: number | null = null;
  private failed = new Set<string>();

  constructor(dataDir: string, ffmpegPath: string, enabled: boolean) {
    this.root = path.join(dataDir, 'trickplay');
    this.ffmpegPath = ffmpegPath;
    this.enabled = enabled;
  }

  /** What thumbnail making is doing, for the admin dashboard. */
  /** Turns this background job on or off from now on. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  activity(): { enabled: boolean; current: number | null; queued: number } {
    return { enabled: this.enabled, current: this.running, queued: this.queue.length };
  }

  private dirFor(file: PlayableFile): string {
    return path.join(this.root, `${file.id}-${file.mtime ?? 0}`);
  }

  /**
   * The manifest for a file if its thumbnails exist; otherwise queues their
   * generation and reports whether that is happening.
   */
  status(file: PlayableFile): { manifest: TrickplayManifest } | { pending: boolean } {
    if (!this.enabled || !file.info?.video || !file.info.duration) return { pending: false };
    const dir = this.dirFor(file);
    try {
      return { manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as TrickplayManifest };
    } catch {
      // Not made yet.
    }
    if (this.failed.has(dir)) return { pending: false };
    if (this.running !== file.id && !this.queue.some(queued => queued.id === file.id)) {
      this.queue.push(file);
      void this.drain();
    }
    return { pending: true };
  }

  /** The path of one sprite sheet, or null if it doesn't exist. */
  sheet(file: PlayableFile, index: number): string | null {
    if (!Number.isInteger(index) || index < 0 || index > 9999) return null;
    const candidate = path.join(this.dirFor(file), `sheet-${String(index + 1).padStart(4, '0')}.jpg`);
    return fs.existsSync(candidate) ? candidate : null;
  }

  /** Resolves when nothing is queued or running; used by tests. */
  async idle(): Promise<void> {
    while (this.running !== null || this.queue.length) await new Promise(resolve => setTimeout(resolve, 100));
  }

  private async drain(): Promise<void> {
    if (this.running !== null) return;
    while (this.queue.length) {
      const file = this.queue.shift()!;
      this.running = file.id;
      try {
        await this.generate(file);
      } catch (error) {
        this.failed.add(this.dirFor(file));
        console.warn(`[trickplay] ${file.title}: ${(error as Error).message}`);
      } finally {
        this.running = null;
      }
    }
  }

  private async generate(file: PlayableFile): Promise<void> {
    const dir = this.dirFor(file);
    const temporary = `${dir}.partial`;
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.mkdirSync(temporary, { recursive: true });
    // Older versions of this file's thumbnails are replaced.
    for (const entry of fs.existsSync(this.root) ? fs.readdirSync(this.root) : []) {
      if (entry.startsWith(`${file.id}-`) && path.join(this.root, entry) !== dir && !entry.endsWith('.partial')) fs.rmSync(path.join(this.root, entry), { recursive: true, force: true });
    }
    const height = tileHeight(file.info?.video?.width, file.info?.video?.height);
    await new Promise<void>((resolve, reject) => {
      execFile(this.ffmpegPath, trickplayArgs(file.path, path.join(temporary, 'sheet-%04d.jpg'), height), { timeout: TIMEOUT_MS, windowsHide: true }, error =>
        error ? reject(new Error(error.message.split('\n').slice(-2).join(' ').slice(0, 300))) : resolve(),
      );
    });
    const sheets = fs.readdirSync(temporary).filter(name => /^sheet-\d{4}\.jpg$/.test(name)).length;
    if (!sheets) throw new Error('ffmpeg produced no thumbnails');
    const manifest: TrickplayManifest = {
      interval: INTERVAL_SECONDS,
      width: TILE_WIDTH,
      height,
      columns: COLUMNS,
      rows: ROWS,
      sheets,
      count: Math.min(Math.ceil(file.info!.duration! / INTERVAL_SECONDS), sheets * COLUMNS * ROWS),
    };
    fs.writeFileSync(path.join(temporary, 'manifest.json'), JSON.stringify(manifest));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(temporary, dir);
  }
}
