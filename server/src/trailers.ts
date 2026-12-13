/**
 * Trailer files kept beside the media, found the way Plex, Jellyfin and
 * Kodi lay them out:
 *
 * - a `Trailers` folder inside a movie's or show's own folder, any video in it
 * - `trailer.mkv` (or `trailer2.mp4`) in a movie's or show's own folder
 * - `Movie (2010)-trailer.mkv` beside `Movie (2010).mkv`, which also works
 *   when movies share one folder
 *
 * These files are never scanned as titles of their own. Trailers found online
 * are a YouTube link from the metadata sources instead (see `metadata.ts`).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { type Db, transaction } from './db.ts';
import { VIDEO_EXTENSIONS } from './parse.ts';
import type { Library } from './scanner.ts';

/** A file name (without extension) that names a trailer: `trailer`, `trailer2`, or anything ending `-trailer`, `.trailer` or `_trailer`. */
const TRAILER_NAME = /^(?:(.*?)[-._])?trailer(\d*)$/i;
const TRAILER_FOLDER = /^trailers?$/i;

export const isTrailerFile = (file: string): boolean => TRAILER_NAME.test(path.parse(file).name);

export interface LocalTrailer {
  id: number;
  name: string;
}

const isVideo = (name: string) => VIDEO_EXTENSIONS.has(path.extname(name).toLowerCase()) && !name.startsWith('.');

async function list(dir: string): Promise<{ files: string[]; folders: string[] }> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return { files: entries.filter(entry => entry.isFile()).map(entry => entry.name), folders: entries.filter(entry => entry.isDirectory()).map(entry => entry.name) };
  } catch {
    return { files: [], folders: [] };
  }
}

/** "Trailer", "Trailer 2", or a Trailers-folder file's own name ("Teaser"). */
function displayName(file: string, inFolder: boolean): string {
  const name = path.parse(file).name;
  const match = TRAILER_NAME.exec(name);
  if (match) return match[2] ? `Trailer ${match[2]}` : 'Trailer';
  return inFolder ? name.replace(/[._]+/g, ' ').trim().slice(0, 120) || 'Trailer' : 'Trailer';
}

/** The trailer files for one title: its own folder's trailers if it has a folder to itself, plus `<file>-trailer.*` beside it. */
async function trailersFor(ownFolder: string | null, mediaFile: string | null): Promise<string[]> {
  const found = new Set<string>();
  if (ownFolder) {
    const { files, folders } = await list(ownFolder);
    for (const file of files) {
      const match = TRAILER_NAME.exec(path.parse(file).name);
      if (isVideo(file) && match && match[1] === undefined) found.add(path.join(ownFolder, file));
    }
    for (const folder of folders.filter(name => TRAILER_FOLDER.test(name))) {
      for (const file of (await list(path.join(ownFolder, folder))).files) if (isVideo(file)) found.add(path.join(ownFolder, folder, file));
    }
  }
  if (mediaFile) {
    const dir = path.dirname(mediaFile);
    const base = path.parse(mediaFile).name.toLowerCase();
    for (const file of (await list(dir)).files) {
      const match = TRAILER_NAME.exec(path.parse(file).name);
      if (isVideo(file) && match?.[1] !== undefined && (match[1].toLowerCase() === base || ownFolder)) found.add(path.join(dir, file));
    }
  }
  return [...found].sort();
}

/** Finds the trailer files of every title in a library, adding new ones and forgetting those that are gone. */
export async function syncTrailers(db: Db, library: Library): Promise<void> {
  const titles = db.prepare("SELECT id, kind, path, folder FROM items WHERE library_id = ? AND kind IN ('movie', 'show')").all(library.id) as
    { id: number; kind: 'movie' | 'show'; path: string | null; folder: string | null }[];
  // A folder holding several movies belongs to none of them: only `<movie>-trailer` files count there.
  const moviesPerFolder = new Map<string, number>();
  for (const title of titles) if (title.kind === 'movie' && title.folder) moviesPerFolder.set(title.folder, (moviesPerFolder.get(title.folder) ?? 0) + 1);
  const root = path.resolve(library.path);

  const wanted: { itemId: number; file: string; name: string; size: number; mtime: number }[] = [];
  for (const title of titles) {
    const ownFolder = title.folder && path.resolve(title.folder) !== root && (title.kind === 'show' || moviesPerFolder.get(title.folder) === 1) ? title.folder : null;
    for (const file of await trailersFor(ownFolder, title.kind === 'movie' ? title.path : null)) {
      try {
        const stat = await fs.stat(file);
        if (stat.isFile()) wanted.push({ itemId: title.id, file, name: displayName(file, TRAILER_FOLDER.test(path.basename(path.dirname(file)))), size: stat.size, mtime: Math.floor(stat.mtimeMs) });
      } catch {
        // Gone between listing and reading.
      }
    }
  }

  transaction(db, () => {
    const existing = db.prepare('SELECT t.id, t.path FROM trailers t JOIN items i ON i.id = t.item_id WHERE i.library_id = ?').all(library.id) as { id: number; path: string }[];
    const keep = new Set(wanted.map(trailer => trailer.file));
    for (const row of existing) if (!keep.has(row.path)) db.prepare('DELETE FROM trailers WHERE id = ?').run(row.id);
    const upsert = db.prepare(`INSERT INTO trailers (item_id, path, name, size, mtime) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (path) DO UPDATE SET item_id = excluded.item_id, name = excluded.name, size = excluded.size, mtime = excluded.mtime`);
    for (const trailer of wanted) upsert.run(trailer.itemId, trailer.file, trailer.name, trailer.size, trailer.mtime);
  });
}

/** A title's trailers for its details: its files, then the YouTube video the metadata sources named. */
export function trailersOf(db: Db, itemId: number): { files: LocalTrailer[]; youtube: string | null } {
  const files = db.prepare('SELECT id, name FROM trailers WHERE item_id = ? ORDER BY path').all(itemId) as unknown as LocalTrailer[];
  const row = db.prepare('SELECT trailer FROM items WHERE id = ?').get(itemId) as { trailer: string | null } | undefined;
  return { files, youtube: youtubeId(row?.trailer) };
}

/** A trailer file and the title it belongs to, for streaming after an access check. */
export function trailerFile(db: Db, id: number): { itemId: number; path: string } | null {
  const row = db.prepare('SELECT item_id, path FROM trailers WHERE id = ?').get(id) as { item_id: number; path: string } | undefined;
  return row ? { itemId: row.item_id, path: row.path } : null;
}

/** A YouTube video id, or null: exactly what goes into a link, never anything else. */
export function youtubeId(value: unknown): string | null {
  return typeof value === 'string' && /^[\w-]{11}$/.test(value) ? value : null;
}

/** The YouTube video id in a Kodi `<trailer>` value: a YouTube plugin path or a youtube.com / youtu.be link. */
export function youtubeIdFromUrl(value: string | null): string | null {
  if (!value) return null;
  const match = /(?:[?&](?:video_?id|v)=|youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:embed|shorts)\/)([\w-]{11})(?![\w-])/i.exec(value);
  return match ? youtubeId(match[1]) : null;
}
