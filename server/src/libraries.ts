/**
 * Library folders and their scans.
 *
 * Scans run one at a time through a queue, whether started from the web UI,
 * by a new library, or by the periodic timer, so two scans never race on the
 * same rows. Metadata lookups follow, one library at a time, and step aside
 * for any scan that is waiting: reading folders takes seconds, while looking
 * up a large library can take hours, and every library's titles should show
 * up long before then.
 */
import { type FSWatcher, watch } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import type { MetadataService } from './metadata.ts';
import { scanAudioLibrary } from './audio.ts';
import type { Library, LibraryKind, ScanResult } from './scanner.ts';
import { type FolderCache, isAudioLibrary, scanLibrary } from './scanner.ts';

/** A change in a watched library is scanned once the folder has been quiet this long... */
const WATCH_QUIET_MS = 15_000;
/** ...or this long after the first change, while a long copy keeps it busy. */
const WATCH_MAX_WAIT_MS = 120_000;
/** Changes not worth a scan: hidden files, and downloads or copies still in progress. */
const IGNORED_CHANGE = /(^|[\\/])\.|\.(part|partial|tmp|temp|crdownload|download|!qb|aria2|ytdl)$/i;
/** Rescans reuse unchanged folders, but read everything again at least this often. */
const FULL_SCAN_EVERY_MS = 24 * 3600_000;

export interface FolderListing {
  /** The folder listed, or null for the list of starting points. */
  path: string | null;
  parent: string | null;
  folders: { name: string; path: string }[];
  truncated: boolean;
}

const MAX_FOLDERS = 1000;
// System and NAS housekeeping folders nobody keeps media in.
const SKIPPED_FOLDERS = /^(\.|@|\$|#recycle$|lost\+found$|proc$|sys$|dev$|System Volume Information$)/i;

/** What the scan queue is doing now, for the admin dashboard. */
export interface LibraryTask {
  libraryId: number;
  library: string;
  /** Reading the library's folders and files, taking music covers from them, or looking up artwork and details. */
  phase: 'scan' | 'covers' | 'lookup';
  done: number;
  total: number;
  /** The file or title being handled. */
  current: string | null;
  startedAt: number;
}

export interface LibraryView extends Library {
  itemCount: number;
  scanning: boolean;
  lastResult: (ScanResult & { error?: string }) | null;
}

export class LibraryManager {
  private db: Db;
  private metadata: MetadataService;
  private ffprobePath: string;
  private queue: number[] = [];
  /** Libraries scanned whose titles still need looking up. */
  private lookups: number[] = [];
  private task: LibraryTask | null = null;
  private running: number | null = null;
  private results = new Map<number, ScanResult & { error?: string }>();
  private idleWaiters: (() => void)[] = [];
  /** Libraries whose lookups were put off by a busy or unreachable source, and when they will be tried again. */
  private retries = new Map<number, NodeJS.Timeout>();
  /** Each library's folders as last read, for quick rescans. */
  private caches = new Map<number, FolderCache>();
  private fullScanAt = new Map<number, number>();
  private fullQueued = new Set<number>();
  private watchers = new Map<number, FSWatcher>();
  private watchTimers = new Map<number, { timer: NodeJS.Timeout; since: number }>();
  /** How long a watched library must be quiet before it's scanned (shorter in tests). */
  watchQuietMs = WATCH_QUIET_MS;
  private watching = false;
  /** Called after each scan and its lookups; queues intro detection. */
  onScanned: (libraryId: number) => void = () => {};
  /** How long to wait before looking up titles a busy source turned away; tests shorten it. */
  retryDelayMs = 5 * 60_000;
  private roots: string[];
  /** For music and audiobook covers and conversions; set by the app. */
  audio: { ffmpegPath: string | null; artDir: string } = { ffmpegPath: null, artDir: '' };

  constructor(db: Db, metadata: MetadataService, ffprobePath: string, roots: string[] = []) {
    this.db = db;
    this.metadata = metadata;
    this.ffprobePath = ffprobePath;
    this.roots = roots;
  }

  list(): LibraryView[] {
    const rows = this.db
      .prepare(
        `SELECT l.*, CASE l.kind
           WHEN 'music' THEN (SELECT COUNT(*) FROM albums a WHERE a.library_id = l.id)
           WHEN 'audiobooks' THEN (SELECT COUNT(*) FROM books b WHERE b.library_id = l.id)
           ELSE (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show')) END AS item_count
         FROM libraries l ORDER BY l.name`,
      )
      .all() as unknown as (Library & { item_count: number })[];
    return rows.map(({ item_count, ...library }) => ({
      ...library,
      itemCount: item_count,
      scanning: this.running === library.id || this.queue.includes(library.id) || this.lookups.includes(library.id),
      lastResult: this.results.get(library.id) ?? null,
    }));
  }

  get(id: number): Library | null {
    return (this.db.prepare('SELECT * FROM libraries WHERE id = ?').get(id) as Library | undefined) ?? null;
  }

  /**
   * Adds a library folder. With `LIBRARY_ROOTS` set, the folder's real path
   * (symbolic links resolved) must lie inside one of the roots, so even an
   * admin account cannot point Kino at the rest of the filesystem.
   */
  async add(name: string, kind: LibraryKind, folder: string): Promise<Library> {
    let resolved: string;
    try {
      resolved = await fs.realpath(path.resolve(folder));
      if (!(await fs.stat(resolved)).isDirectory()) throw new Error();
    } catch {
      throw new Error(`The server can't see a folder at ${path.resolve(folder)}. Inside Docker, use the path where the folder is mounted, such as /media/movies.`);
    }
    if (this.roots.length && !(await this.insideRoots(resolved))) throw new Error(`Libraries must be inside ${this.roots.join(' or ')} (set by LIBRARY_ROOTS).`);
    const result = this.db.prepare('INSERT INTO libraries (name, kind, path) VALUES (?, ?, ?)').run(name, kind, resolved);
    const library = this.get(Number(result.lastInsertRowid))!;
    this.scan(library.id);
    if (this.watching) this.watchFolder(library);
    return library;
  }

  /** The configured roots with symbolic links resolved, or the filesystem root when none are set. */
  private async realRoots(): Promise<string[]> {
    if (!this.roots.length) return [path.parse(process.cwd()).root];
    return Promise.all(this.roots.map(root => fs.realpath(root).catch(() => root)));
  }

  private async insideRoots(resolved: string): Promise<boolean> {
    return (await this.realRoots()).some(root => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
  }

  /**
   * Lists the folders (never files) in one folder, for the admin's folder
   * picker. Listing is confined to the library roots after resolving symbolic
   * links, symbolic links themselves are not offered, and housekeeping folders
   * are skipped. With no folder given, lists the roots.
   */
  async browse(folder: string | null): Promise<FolderListing> {
    const roots = await this.realRoots();
    if (!folder) return { path: null, parent: null, folders: roots.map(root => ({ name: root, path: root })), truncated: false };
    let resolved: string;
    try {
      resolved = await fs.realpath(path.resolve(folder));
      if (!(await fs.stat(resolved)).isDirectory()) throw new Error();
    } catch {
      throw new Error(`There's no folder at ${path.resolve(folder)}.`);
    }
    if (!(await this.insideRoots(resolved))) throw new Error('That folder is outside the allowed library folders.');
    let entries;
    try {
      entries = await fs.readdir(resolved, { withFileTypes: true });
    } catch {
      throw new Error("The server isn't allowed to read that folder.");
    }
    const folders = entries
      .filter(entry => entry.isDirectory() && !SKIPPED_FOLDERS.test(entry.name))
      .map(entry => ({ name: entry.name, path: path.join(resolved, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const parent = path.dirname(resolved);
    return {
      path: resolved,
      parent: !roots.includes(resolved) && parent !== resolved && (await this.insideRoots(parent)) ? parent : null,
      folders: folders.slice(0, MAX_FOLDERS),
      truncated: folders.length > MAX_FOLDERS,
    };
  }

  /**
   * Watches every library folder, so a file added, removed or renamed is
   * scanned within a minute instead of at the next scheduled scan. Network
   * shares often don't report changes; scheduled scans still catch those.
   */
  watchFolders(): void {
    this.watching = true;
    for (const library of this.db.prepare('SELECT * FROM libraries').all() as unknown as Library[]) this.watchFolder(library);
  }

  private watchFolder(library: Library): void {
    if (this.watchers.has(library.id)) return;
    try {
      const watcher = watch(library.path, { recursive: true, persistent: false }, (_event, name) => {
        if (!name || !IGNORED_CHANGE.test(String(name))) this.changed(library.id);
      });
      watcher.on('error', error => {
        console.warn(`[watch] ${library.name}: ${(error as Error).message}; scheduled scans will pick up changes.`);
        this.unwatch(library.id);
      });
      this.watchers.set(library.id, watcher);
    } catch (error) {
      console.warn(`[watch] ${library.name}: can't watch ${library.path} (${(error as Error).message}); scheduled scans will pick up changes.`);
    }
  }

  private changed(id: number): void {
    const now = Date.now();
    const waiting = this.watchTimers.get(id);
    if (waiting) clearTimeout(waiting.timer);
    const since = waiting?.since ?? now;
    const timer = setTimeout(() => {
      this.watchTimers.delete(id);
      this.scan(id);
    }, Math.max(0, Math.min(this.watchQuietMs, since + WATCH_MAX_WAIT_MS - now)));
    timer.unref();
    this.watchTimers.set(id, { timer, since });
  }

  private unwatch(id: number): void {
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
    const waiting = this.watchTimers.get(id);
    if (waiting) clearTimeout(waiting.timer);
    this.watchTimers.delete(id);
  }

  remove(id: number): void {
    this.unwatch(id);
    this.caches.delete(id);
    this.queue = this.queue.filter(queued => queued !== id);
    this.lookups = this.lookups.filter(queued => queued !== id);
    this.db.prepare('DELETE FROM libraries WHERE id = ?').run(id);
    this.results.delete(id);
  }

  /**
   * Queues a scan of one library, or of all of them. A full scan reads every
   * folder again; otherwise folders that haven't changed are taken as they
   * were (the Scan button asks for a full one).
   */
  scan(id?: number, options: { full?: boolean } = {}): void {
    const ids = id ? [id] : (this.db.prepare('SELECT id FROM libraries').all() as { id: number }[]).map(row => row.id);
    if (options.full) for (const libraryId of ids) this.fullQueued.add(libraryId);
    // A library whose titles are being looked up can still be rescanned; the lookups pause for it.
    for (const libraryId of ids) if (!this.queue.includes(libraryId)) this.queue.push(libraryId);
    void this.drain();
  }

  /** Forgets metadata for a library's items so the next lookup redoes it. */
  refreshMetadata(id: number): void {
    this.db.prepare('UPDATE items SET metadata_checked_at = NULL WHERE library_id = ?').run(id);
    this.scan(id);
  }

  /** Cancels any pending retries; used at shutdown. */
  stop(): void {
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    this.watching = false;
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
  }

  /** The task running now and what waits behind it. */
  activity(): { task: LibraryTask | null; waitingScans: string[]; waitingLookups: string[]; retrying: string[] } {
    const name = (id: number) => this.get(id)?.name ?? `Library ${id}`;
    return {
      task: this.task ? { ...this.task } : null,
      waitingScans: this.queue.map(name),
      waitingLookups: this.lookups.filter(id => !(this.task?.phase === 'lookup' && this.task.libraryId === id)).map(name),
      retrying: [...this.retries.keys()].map(name),
    };
  }

  /** Resolves when no scan is running or queued; used by tests and shutdown. */
  idle(): Promise<void> {
    if (this.running === null && this.queue.length === 0 && this.lookups.length === 0) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  /** The folder cache a scan of a library uses: a fresh one when the scan must read everything again. */
  private folderCache(id: number): FolderCache {
    const full = this.fullQueued.delete(id) || Date.now() - (this.fullScanAt.get(id) ?? 0) > FULL_SCAN_EVERY_MS || !this.caches.has(id);
    if (full) {
      this.caches.set(id, new Map());
      this.fullScanAt.set(id, Date.now());
    }
    return this.caches.get(id)!;
  }

  private async drain(): Promise<void> {
    if (this.running !== null) return;
    while (this.queue.length || this.lookups.length) {
      if (this.queue.length) {
        const id = this.queue.shift()!;
        const library = this.get(id);
        if (!library) continue;
        this.running = id;
        const started = Date.now();
        this.task = { libraryId: id, library: library.name, phase: 'scan', done: 0, total: 0, current: null, startedAt: started };
        try {
          const progress = (done: number, total: number, current: string | null, phase: 'scan' | 'covers' = 'scan') => {
            // A new step starts its own clock, so the time left is for that step.
            if (phase !== this.task!.phase) this.task!.startedAt = Date.now();
            Object.assign(this.task!, { done, total, current, phase });
          };
          const result = isAudioLibrary(library.kind)
            ? await scanAudioLibrary(this.db, library, { ffprobePath: this.ffprobePath, ffmpegPath: this.audio.ffmpegPath, artDir: this.audio.artDir, onProgress: progress })
            : await scanLibrary(this.db, library, this.ffprobePath, progress, this.folderCache(id));
          this.results.set(id, result);
          console.log(`[scan] ${library.name}: ${result.added} added, ${result.updated} updated, ${result.removed} removed, ${result.skipped.length} skipped in ${Date.now() - started} ms`);
          // Music and audiobooks are described by their own tags; there is nothing to look up.
          if (!isAudioLibrary(library.kind) && !this.lookups.includes(id)) this.lookups.push(id);
        } catch (error) {
          this.results.set(id, { added: 0, updated: 0, removed: 0, skipped: [], error: (error as Error).message });
          console.warn(`[scan] ${library.name}: ${(error as Error).message}`);
        } finally {
          this.running = null;
          this.task = null;
        }
        continue;
      }
      const id = this.lookups[0]!;
      const library = this.get(id);
      if (!library) {
        this.lookups.shift();
        continue;
      }
      this.running = id;
      this.task = { libraryId: id, library: library.name, phase: 'lookup', done: 0, total: 0, current: null, startedAt: Date.now() };
      try {
        // A waiting scan goes first; these lookups carry on after it.
        const { deferred, stopped } = await this.metadata.refreshPending(
          id,
          () => this.queue.length > 0,
          (done, total, current) => Object.assign(this.task!, { done, total, current }),
        );
        if (stopped) continue;
        this.lookups.shift();
        if (library.kind === 'shows') this.onScanned(id);
        // A rate limit should not cost an hour: try those titles again in a few minutes.
        if (deferred && !this.retries.has(id)) {
          const timer = setTimeout(() => {
            this.retries.delete(id);
            this.scan(id);
          }, this.retryDelayMs);
          timer.unref();
          this.retries.set(id, timer);
        }
      } catch (error) {
        this.lookups.shift();
        console.warn(`[metadata] ${library.name}: ${(error as Error).message}`);
      } finally {
        this.running = null;
        this.task = null;
      }
    }
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}
