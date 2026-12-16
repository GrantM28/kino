/**
 * Backing up and restoring Kino's database, which holds every account,
 * setting, watch history and library entry (the media files themselves and
 * the artwork cache are not in it).
 *
 * A backup is a consistent copy made with `VACUUM INTO`, safe to take while
 * Kino runs. A restore can't swap the database under a running server, so an
 * uploaded backup is checked and set aside as `restore-pending.db`; the next
 * time Kino starts it keeps the current database as
 * `kino-before-restore-<time>.db` and puts the backup in its place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from './db.ts';

export const PENDING_FILE = 'restore-pending.db';
/** The largest backup accepted for a restore. */
export const MAX_RESTORE_BYTES = 4 * 1024 ** 3;

export class RestoreError extends Error {}

const stamp = (time: number) => new Date(time).toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** Writes a consistent copy of the database to a new file and returns its path. */
export function makeBackup(db: Db, folder: string, now = Date.now()): string {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `kino-backup-${stamp(now)}.db`);
  fs.rmSync(file, { force: true });
  db.prepare('VACUUM INTO ?').run(file);
  return file;
}

export interface BackupSummary {
  version: number;
  users: number;
  admins: number;
  titles: number;
  libraries: number;
}

/**
 * Checks that a file is a Kino database this version can use: SQLite, intact,
 * Kino's tables, no newer than this server, and with an admin to sign in as.
 */
export function inspectBackup(file: string, currentVersion: number): BackupSummary {
  let db: DatabaseSync;
  try {
    const head = Buffer.alloc(16);
    const handle = fs.openSync(file, 'r');
    try {
      fs.readSync(handle, head, 0, 16, 0);
    } finally {
      fs.closeSync(handle);
    }
    if (head.toString('latin1') !== 'SQLite format 3\0') throw new RestoreError("That isn't a Kino backup.");
    db = new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    if (error instanceof RestoreError) throw error;
    throw new RestoreError("That isn't a Kino backup.");
  }
  try {
    const check = db.prepare('PRAGMA quick_check').get() as Record<string, string>;
    if (Object.values(check)[0] !== 'ok') throw new RestoreError('That backup is damaged.');
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name));
    if (!['users', 'items', 'libraries', 'server_settings'].every(name => tables.has(name))) throw new RestoreError("That isn't a Kino backup.");
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version > currentVersion) throw new RestoreError('That backup is from a newer Kino. Update this server first.');
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    const summary = {
      version,
      users: count('SELECT COUNT(*) AS n FROM users'),
      admins: count('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1'),
      titles: count("SELECT COUNT(*) AS n FROM items WHERE kind IN ('movie', 'show')"),
      libraries: count('SELECT COUNT(*) AS n FROM libraries'),
    };
    if (!summary.admins) throw new RestoreError('That backup has no admin to sign in as.');
    return summary;
  } finally {
    db.close();
  }
}

/** Sets a checked backup aside to replace the database at the next start. */
export function stageRestore(dataDir: string, file: string): void {
  fs.renameSync(file, path.join(dataDir, PENDING_FILE));
}

/** Whether a restore is waiting for a restart. */
export function restorePending(dataDir: string): boolean {
  return fs.existsSync(path.join(dataDir, PENDING_FILE));
}

/** Cancels a restore that is waiting for a restart. */
export function cancelRestore(dataDir: string): void {
  fs.rmSync(path.join(dataDir, PENDING_FILE), { force: true });
}

/**
 * At startup, before the database opens: puts a waiting backup in place,
 * keeping the database it replaces (and its write-ahead log) beside it.
 */
export function applyPendingRestore(dataDir: string, now = Date.now()): boolean {
  const pending = path.join(dataDir, PENDING_FILE);
  if (!fs.existsSync(pending)) return false;
  const current = path.join(dataDir, 'kino.db');
  const kept = path.join(dataDir, `kino-before-restore-${stamp(now)}.db`);
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(current + suffix)) fs.renameSync(current + suffix, kept + suffix);
  }
  fs.renameSync(pending, current);
  console.log(`[backup] Restored the database from a backup; the one it replaced is kept as ${path.basename(kept)}.`);
  return true;
}
