/**
 * The server's health, for Settings → Health: whether the disks have room,
 * recordings failed lately, files can't be read, ffmpeg is there, and the
 * GPU that was asked for is working. Each check says ok, info, warn or error,
 * with a line saying what it found and, for some, the files or recordings
 * involved.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { LibraryView } from './libraries.ts';
import type { EncoderInfo } from './transcode.ts';

export type HealthStatus = 'ok' | 'info' | 'warn' | 'error';

export interface HealthCheck {
  id: string;
  title: string;
  status: HealthStatus;
  detail: string;
  /** Things to look at: file paths, recordings, folders. */
  items?: { label: string; note?: string }[];
}

/** Below either of these, a disk is getting full. */
const LOW_FRACTION = 0.1;
const LOW_BYTES = 20 * 1024 ** 3;
/** Below either of these, it's urgent. */
const CRITICAL_FRACTION = 0.03;
const CRITICAL_BYTES = 5 * 1024 ** 3;

const MAX_ITEMS = 50;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(bytes >= 100 * 1024 ** 3 ? 0 : 1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** Free and total space on the disk holding a folder, or null when it can't be read. */
export function diskSpace(folder: string): { free: number; total: number } | null {
  try {
    const stats = fs.statfsSync(folder);
    return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
  } catch {
    return null;
  }
}

export function checkHealth(db: Db, config: Config, libraries: LibraryView[], encoder: EncoderInfo | null, now = Date.now()): HealthCheck[] {
  return [disks(config, libraries), unreadable(db, libraries), recordings(db, now), ffmpeg(encoder), gpu(config, encoder)];
}

function disks(config: Config, libraries: LibraryView[]): HealthCheck {
  const folders = [
    { label: 'Kino data', folder: config.dataDir },
    { label: 'Conversions', folder: config.transcodeDir },
    { label: 'Recordings', folder: config.recordingsDir },
    ...libraries.map(library => ({ label: library.name, folder: library.path })),
  ];
  // Folders on the same disk are listed once, under every name that shares it.
  const seen = new Map<string, { labels: string[]; free: number; total: number }>();
  const missing: string[] = [];
  for (const { label, folder } of folders) {
    const space = diskSpace(fs.existsSync(folder) ? folder : path.dirname(folder));
    if (!space) {
      missing.push(label);
      continue;
    }
    const key = `${space.total}:${space.free}`;
    const entry = seen.get(key) ?? { labels: [], free: space.free, total: space.total };
    entry.labels.push(label);
    seen.set(key, entry);
  }
  const disks = [...seen.values()];
  const level = (disk: { free: number; total: number }): HealthStatus =>
    disk.free < CRITICAL_BYTES || disk.free / disk.total < CRITICAL_FRACTION ? 'error' : disk.free < LOW_BYTES || disk.free / disk.total < LOW_FRACTION ? 'warn' : 'ok';
  const worst = disks.reduce<HealthStatus>((status, disk) => worse(status, level(disk)), missing.length ? 'warn' : 'ok');
  const items = disks.map(disk => ({ label: disk.labels.join(', '), note: `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}${level(disk) === 'ok' ? '' : level(disk) === 'error' ? ' (nearly full)' : ' (getting full)'}` }));
  for (const label of missing) items.push({ label, note: "Can't be read" });
  const tightest = disks.reduce<{ free: number; total: number } | null>((low, disk) => (!low || disk.free < low.free ? disk : low), null);
  return {
    id: 'disks',
    title: 'Disk space',
    status: worst,
    detail: worst === 'ok' ? `Every disk has room${tightest ? `; the fullest has ${formatBytes(tightest.free)} free` : ''}.` : worst === 'error' ? 'A disk is nearly full. Recordings and conversions fail without room.' : missing.length && disks.every(disk => level(disk) === 'ok') ? "A folder Kino uses can't be read." : 'A disk is getting full.',
    items,
  };
}

function unreadable(db: Db, libraries: LibraryView[]): HealthCheck {
  const rows = db.prepare(
    `SELECT i.path, l.name AS library FROM items i JOIN libraries l ON l.id = i.library_id
     WHERE i.kind IN ('movie', 'episode') AND (i.media_info IS NULL OR json_extract(i.media_info, '$.video') IS NULL) ORDER BY i.path`,
  ).all() as { path: string; library: string }[];
  const skipped = libraries.flatMap(library => (library.lastResult?.skipped ?? []).map(file => ({ file, library: library.name })));
  const items = [
    ...rows.slice(0, MAX_ITEMS).map(row => ({ label: row.path, note: `${row.library}: no video could be read` })),
    ...skipped.slice(0, MAX_ITEMS).map(entry => ({ label: entry.file, note: `${entry.library}: skipped by the last scan` })),
  ];
  const parts = [rows.length ? `${rows.length} file${rows.length === 1 ? '' : 's'} with no readable video` : null, skipped.length ? `${skipped.length} skipped by the last scans (see Libraries)` : null].filter(Boolean);
  return {
    id: 'files',
    title: 'Unplayable files',
    status: rows.length ? 'warn' : skipped.length ? 'info' : 'ok',
    detail: parts.length ? `${parts.join(', ')}.` : 'Every file in the libraries could be read.',
    items,
  };
}

function recordings(db: Db, now: number): HealthCheck {
  const rows = db.prepare("SELECT title, start, channel_name, error FROM recordings WHERE status = 'failed' AND start > ? ORDER BY start DESC LIMIT ?").all(now - 7 * 86_400_000, MAX_ITEMS) as { title: string; start: number; channel_name: string; error: string | null }[];
  return {
    id: 'recordings',
    title: 'Recordings',
    status: rows.length ? 'warn' : 'ok',
    detail: rows.length ? `${rows.length} recording${rows.length === 1 ? '' : 's'} failed in the last week.` : 'No recordings failed in the last week.',
    items: rows.map(row => ({ label: `${row.title} · ${row.channel_name} · ${new Date(row.start).toLocaleString()}`, note: row.error ?? undefined })),
  };
}

function ffmpeg(encoder: EncoderInfo | null): HealthCheck {
  if (!encoder) return { id: 'ffmpeg', title: 'ffmpeg', status: 'info', detail: 'Still checking.' };
  return encoder.ffmpeg
    ? { id: 'ffmpeg', title: 'ffmpeg', status: 'ok', detail: `ffmpeg ${encoder.version ?? ''} is ready to convert video.`.replace('  ', ' ') }
    : { id: 'ffmpeg', title: 'ffmpeg', status: 'error', detail: "ffmpeg isn't installed or can't run, so nothing that needs converting will play, and Live TV and recordings won't work." };
}

function gpu(config: Config, encoder: EncoderInfo | null): HealthCheck {
  const wanted = config.hardwareAcceleration;
  if (!encoder || !encoder.ffmpeg) return { id: 'gpu', title: 'GPU', status: 'info', detail: 'Waiting on ffmpeg.' };
  if (encoder.hardware) return { id: 'gpu', title: 'GPU', status: 'ok', detail: `Converting on the GPU (${encoder.encoder}).` };
  const deviceGone = (wanted === 'vaapi' || wanted === 'qsv') && config.renderDevice && !fs.existsSync(config.renderDevice);
  if (wanted === 'none') return { id: 'gpu', title: 'GPU', status: 'ok', detail: 'Converting on the CPU, as set.' };
  if (wanted === 'auto') {
    return { id: 'gpu', title: 'GPU', status: 'info', detail: `No working GPU was found, so video converts on the CPU.${encoder.gpuNote ? ` ${encoder.gpuNote}` : ''}` };
  }
  return {
    id: 'gpu',
    title: 'GPU',
    status: 'error',
    detail: deviceGone
      ? `${wanted.toUpperCase()} is set, but ${config.renderDevice} isn't there; is the GPU passed through to the container? Converting on the CPU meanwhile.`
      : `${wanted.toUpperCase()} is set, but a test conversion failed, so video converts on the CPU.${encoder.gpuNote ? ` ${encoder.gpuNote}` : ''}`,
  };
}

const ORDER: HealthStatus[] = ['ok', 'info', 'warn', 'error'];
const worse = (a: HealthStatus, b: HealthStatus): HealthStatus => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

/** The worst status among checks. */
export function overall(checks: HealthCheck[]): HealthStatus {
  return checks.reduce<HealthStatus>((status, check) => worse(status, check.status), 'ok');
}
