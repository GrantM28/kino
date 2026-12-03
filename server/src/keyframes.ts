/**
 * Where a video's key frames are, so a conversion can copy the video stream
 * instead of re-encoding it.
 *
 * Copied video can only be cut where a key frame already is, so the HLS
 * playlist for a copy has to be built from the file's real key frames. They
 * are read once per file version with ffprobe, from packet flags (no decoding,
 * so it runs at disk speed), cached under the data folder, and replaced when
 * the file changes. Only one file is read at a time.
 *
 * As everywhere else, ffprobe gets an argument array, a path from the
 * database, and a `file`-only protocol whitelist.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayableFile } from './catalog.ts';

const TIMEOUT_MS = 10 * 60_000;

export function keyframeArgs(file: string): string[] {
  return ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags:format=start_time', '-of', 'csv=p=0', '-i', file];
}

/**
 * Key frame times, in seconds from the start of the file, out of ffprobe's
 * CSV: one `pts_time,flags` line per packet and a lone `start_time` line for
 * the container, whose start is subtracted so times match ffmpeg's `-ss`.
 */
export function parseKeyframes(lines: string[]): number[] {
  let start = 0;
  const times: number[] = [];
  for (const line of lines) {
    const [first, flags] = line.trim().split(',');
    const value = Number(first);
    if (!first || !Number.isFinite(value)) continue;
    if (flags === undefined) start = value;
    else if (flags.includes('K')) times.push(value);
  }
  const relative = times.map(time => Math.round((time - start) * 1e6) / 1e6).filter(time => time >= 0);
  return [...new Set(relative)].sort((a, b) => a - b);
}

export class KeyframeIndex {
  private root: string;
  private ffprobePath: string;
  private pending = new Map<string, Promise<number[] | null>>();
  private queue: Promise<unknown> = Promise.resolve();
  private failed = new Set<string>();

  constructor(dataDir: string, ffprobePath: string) {
    this.root = path.join(dataDir, 'keyframes');
    this.ffprobePath = ffprobePath;
  }

  private cacheFile(file: PlayableFile): string {
    return path.join(this.root, `${file.id}-${file.mtime ?? 0}.json`);
  }

  /**
   * The file's key frame times. When they haven't been read yet, reading
   * starts (or continues) in the background, and this waits up to `waitMs`
   * for it before giving up with null; a later call picks up the result.
   */
  async lookup(file: PlayableFile, waitMs: number): Promise<number[] | null> {
    const target = this.cacheFile(file);
    try {
      return JSON.parse(fs.readFileSync(target, 'utf8')) as number[];
    } catch {
      // Not read yet.
    }
    if (this.failed.has(target)) return null;
    let job = this.pending.get(target);
    if (!job) {
      job = this.queue
        .then(() => this.extract(file, target))
        .catch((error: Error) => {
          this.failed.add(target);
          console.warn(`[keyframes] ${file.title}: ${error.message}`);
          return null;
        })
        .finally(() => this.pending.delete(target));
      this.queue = job;
      this.pending.set(target, job);
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    try {
      return await Promise.race([job, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Resolves when nothing is being read; used by tests. */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending.values()]);
  }

  private async extract(file: PlayableFile, target: string): Promise<number[]> {
    const lines = await new Promise<string[]>((resolve, reject) => {
      const child = spawn(this.ffprobePath, keyframeArgs(file.path), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const kept: string[] = [];
      let rest = '';
      let errors = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        const parts = (rest + chunk).split('\n');
        rest = parts.pop() ?? '';
        // Only key frames and the start time are kept, so memory stays small.
        for (const line of parts) if (!line.includes(',') || line.includes('K')) kept.push(line);
      });
      child.stderr.on('data', chunk => {
        if (errors.length < 2000) errors += String(chunk);
      });
      child.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', code => {
        clearTimeout(timer);
        if (rest) kept.push(rest);
        if (code === 0) resolve(kept);
        else reject(new Error(`ffprobe exited with ${code}: ${errors.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`));
      });
    });
    const times = parseKeyframes(lines);
    if (!times.length) throw new Error('no key frames found');
    fs.mkdirSync(this.root, { recursive: true });
    // Older versions of this file's key frames are replaced.
    for (const entry of fs.readdirSync(this.root)) {
      if (entry.startsWith(`${file.id}-`) && path.join(this.root, entry) !== target) fs.rmSync(path.join(this.root, entry), { force: true });
    }
    fs.writeFileSync(`${target}.partial`, JSON.stringify(times));
    fs.renameSync(`${target}.partial`, target);
    return times;
  }
}
