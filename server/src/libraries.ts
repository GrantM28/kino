/**
 * Library folders and their scans.
 *
 * Scans run one at a time through a queue, whether started from the web UI,
 * by a new library, or by the periodic timer, so two scans never race on the
 * same rows. Metadata lookups follow each scan.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import type { MetadataService } from './metadata.ts';
import type { Library, ScanResult } from './scanner.ts';
import { scanLibrary } from './scanner.ts';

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
  private running: number | null = null;
  private results = new Map<number, ScanResult & { error?: string }>();
  private idleWaiters: (() => void)[] = [];
  private roots: string[];

  constructor(db: Db, metadata: MetadataService, ffprobePath: string, roots: string[] = []) {
    this.db = db;
    this.metadata = metadata;
    this.ffprobePath = ffprobePath;
    this.roots = roots;
  }

  list(): LibraryView[] {
    const rows = this.db
      .prepare("SELECT l.*, (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show')) AS item_count FROM libraries l ORDER BY l.name")
      .all() as unknown as (Library & { item_count: number })[];
    return rows.map(({ item_count, ...library }) => ({
      ...library,
      itemCount: item_count,
      scanning: this.running === library.id || this.queue.includes(library.id),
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
  async add(name: string, kind: 'movies' | 'shows', folder: string): Promise<Library> {
    let resolved: string;
    try {
      resolved = await fs.realpath(path.resolve(folder));
      if (!(await fs.stat(resolved)).isDirectory()) throw new Error();
    } catch {
      throw new Error(`The server can't see a folder at ${path.resolve(folder)}. Inside Docker, use the path where the folder is mounted, such as /media/movies.`);
    }
    if (this.roots.length) {
      const realRoots = await Promise.all(this.roots.map(root => fs.realpath(root).catch(() => root)));
      const inside = realRoots.some(root => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
      if (!inside) throw new Error(`Libraries must be inside ${this.roots.join(' or ')} (set by LIBRARY_ROOTS).`);
    }
    const result = this.db.prepare('INSERT INTO libraries (name, kind, path) VALUES (?, ?, ?)').run(name, kind, resolved);
    const library = this.get(Number(result.lastInsertRowid))!;
    this.scan(library.id);
    return library;
  }

  remove(id: number): void {
    this.queue = this.queue.filter(queued => queued !== id);
    this.db.prepare('DELETE FROM libraries WHERE id = ?').run(id);
    this.results.delete(id);
  }

  /** Queues a scan of one library, or of all of them. */
  scan(id?: number): void {
    const ids = id ? [id] : (this.db.prepare('SELECT id FROM libraries').all() as { id: number }[]).map(row => row.id);
    for (const libraryId of ids) if (!this.queue.includes(libraryId) && this.running !== libraryId) this.queue.push(libraryId);
    void this.drain();
  }

  /** Forgets metadata for a library's items so the next lookup redoes it. */
  refreshMetadata(id: number): void {
    this.db.prepare('UPDATE items SET metadata_checked_at = NULL WHERE library_id = ?').run(id);
    this.scan(id);
  }

  /** Resolves when no scan is running or queued; used by tests and shutdown. */
  idle(): Promise<void> {
    if (this.running === null && this.queue.length === 0) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  private async drain(): Promise<void> {
    if (this.running !== null) return;
    while (this.queue.length) {
      const id = this.queue.shift()!;
      const library = this.get(id);
      if (!library) continue;
      this.running = id;
      const started = Date.now();
      try {
        const result = await scanLibrary(this.db, library, this.ffprobePath);
        this.results.set(id, result);
        console.log(`[scan] ${library.name}: ${result.added} added, ${result.updated} updated, ${result.removed} removed, ${result.skipped.length} skipped in ${Date.now() - started} ms`);
        await this.metadata.refreshPending(id);
      } catch (error) {
        this.results.set(id, { added: 0, updated: 0, removed: 0, skipped: [], error: (error as Error).message });
        console.warn(`[scan] ${library.name}: ${(error as Error).message}`);
      } finally {
        this.running = null;
      }
    }
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}
