/**
 * Walks a library folder and brings the `items` table in line with the disk.
 *
 * Movies: every video file is a movie, titled from its folder when the file
 * sits in its own folder (`Title (Year)/...`), else from the file name.
 * Shows: every top-level folder is a show and the video files below it are
 * episodes, numbered from `S01E02`/`1x02` in the file name.
 *
 * Unchanged files (same size and mtime) are left alone, so a rescan of a big
 * library only probes what is new. Files that disappeared are removed along
 * with their watch progress, and shows left with no episodes go too.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { nfoCandidates } from './nfo.ts';
import { dateInName, isSpecial, type ParsedEpisode, parseEpisode, parseLooseEpisode, parseSeasonFolder, parseTitle, placeAbsolute, sortTitle, titleFromName, VIDEO_EXTENSIONS } from './parse.ts';
import { type MediaInfo, probe } from './probe.ts';
import { syncSidecars } from './subtitles.ts';
import { isTrailerFile, syncTrailers } from './trailers.ts';

export type LibraryKind = 'movies' | 'shows' | 'music' | 'audiobooks';

/** Libraries of audio rather than video, scanned and played by audio.ts. */
export const isAudioLibrary = (kind: LibraryKind): boolean => kind === 'music' || kind === 'audiobooks';

export interface Library {
  id: number;
  name: string;
  kind: LibraryKind;
  path: string;
  last_scan_at: number | null;
}

export interface ScanResult {
  added: number;
  updated: number;
  removed: number;
  skipped: string[];
}

const IGNORED_FOLDERS = /^(extras?|featurettes?|behind the scenes|deleted scenes|interviews|trailers?|samples?|@eadir|\.\w+)$/i;

interface FoundFile {
  file: string;
  relative: string[];
  size: number;
  mtime: number;
  /** When the file arrived in the library folder, from the file itself (see {@link fileAddedAt}). */
  addedAt: number;
}

/** Before this, a file date is a broken or missing timestamp, not a real one (1 Jan 1990). */
const EARLIEST_DATE = 631_152_000_000;

/**
 * When a file was added to the library, from its timestamps on disk rather
 * than from when Kino first scanned it, so a library scanned all at once still
 * has a true "recently added" order. Its creation time where the file system
 * keeps one (ext4, ZFS, Btrfs, NTFS, APFS), since a copy that preserves the
 * old modification date is still new to the library; otherwise its
 * modification time, which is when a download or copy finished. Never in the future.
 */
export function fileAddedAt(stat: { birthtimeMs: number; mtimeMs: number }, now = Date.now()): number {
  const created = stat.birthtimeMs > EARLIEST_DATE ? stat.birthtimeMs : null;
  const modified = stat.mtimeMs > EARLIEST_DATE ? stat.mtimeMs : null;
  return Math.floor(Math.min(created ?? modified ?? now, now));
}

/**
 * What a folder held at the last scan. A folder's modification time changes
 * whenever a file or folder in it is added, removed or renamed, so while it
 * stands still its listing and its videos' sizes and dates are reused instead
 * of being read again: a rescan of a large, unchanged library reads one date
 * per folder.
 */
export interface FolderSnapshot {
  mtime: number;
  names: string[];
  folders: string[];
  videos: FoundFile[];
}
export type FolderCache = Map<string, FolderSnapshot>;

/** Folders read at once while walking a library. */
const WALK_CONCURRENCY = 16;

/**
 * Every video under `root`, plus the file names in each folder that held one
 * (for finding subtitles). Folders are read several at a time; with a cache,
 * unchanged folders are taken from it (see {@link FolderSnapshot}).
 */
async function walk(root: string, cache: FolderCache | null = null): Promise<{ files: FoundFile[]; folders: Map<string, string[]> }> {
  const found: FoundFile[] = [];
  const folders = new Map<string, string[]>();
  const seen = new Set<string>();
  const pending: [string, string[]][] = [[root, []]];
  async function visit(dir: string, parts: string[]): Promise<void> {
    seen.add(dir);
    let mtime: number;
    try {
      mtime = Math.floor((await fs.stat(dir)).mtimeMs);
    } catch {
      return;
    }
    let snapshot = cache?.get(dir);
    if (!snapshot || snapshot.mtime !== mtime) {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const names = entries.filter(entry => entry.isFile()).map(entry => entry.name);
      const subfolders = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_FOLDERS.test(entry.name)).map(entry => entry.name);
      const videoNames = entries.filter(entry => entry.isFile() && !entry.name.startsWith('.') && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase()) && !/\bsample\b/i.test(entry.name) && !isTrailerFile(entry.name)).map(entry => entry.name);
      const videos = (await Promise.all(videoNames.map(async name => {
        const full = path.join(dir, name);
        try {
          const stat = await fs.stat(full);
          return { file: full, relative: [...parts, name], size: stat.size, mtime: Math.floor(stat.mtimeMs), addedAt: fileAddedAt(stat) };
        } catch {
          return null;
        }
      }))).filter((video): video is FoundFile => video !== null);
      snapshot = { mtime, names, folders: subfolders, videos };
      cache?.set(dir, snapshot);
    }
    if (snapshot.videos.length) folders.set(dir, snapshot.names);
    found.push(...snapshot.videos);
    for (const name of snapshot.folders) pending.push([path.join(dir, name), [...parts, name]]);
  }
  const running = new Set<Promise<void>>();
  while (pending.length || running.size) {
    while (pending.length && running.size < WALK_CONCURRENCY) {
      const [dir, parts] = pending.shift()!;
      const task: Promise<void> = visit(dir, parts).finally(() => running.delete(task));
      running.add(task);
    }
    if (running.size) await Promise.race(running);
  }
  if (cache) for (const dir of [...cache.keys()]) if (!seen.has(dir)) cache.delete(dir);
  found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { files: found, folders };
}

/** Files read by ffprobe at once: enough to keep a NAS busy without swamping it. */
const PROBE_CONCURRENCY = 4;

/** Runs `work` over `items`, `limit` at a time. */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

/** The probe's duration, container, and full stream info, as stored on an item row. */
function probed(info: MediaInfo | null): [number | null, string | null, string | null] {
  return [info?.duration ?? null, info?.container ?? null, info ? JSON.stringify(info) : null];
}

interface ExistingRow {
  id: number;
  path: string;
  size: number | null;
  mtime: number | null;
  added_at: number;
}

/** A movie's title and year from its folder (`Title (Year)/`), else its file name. */
function movieName(found: { file: string; relative: string[] }): { title: string; year: number | null } {
  const fromFolder = found.relative.length > 1 ? parseTitle(found.relative.at(-2)!) : null;
  const fromFile = parseTitle(path.parse(found.file).name);
  return fromFolder?.title ? { title: fromFolder.title, year: fromFolder.year ?? fromFile.year } : fromFile;
}

/**
 * Movies no source has matched keep the name they were first given, so when
 * Kino learns to read names better, a rescan renames them and looks them up
 * again. Matched or hand-fixed titles are left alone.
 */
function renameUnmatched(db: Db, libraryId: number, files: { file: string; relative: string[] }[]): void {
  const rows = db.prepare(
    "SELECT id, path, title, year FROM items WHERE library_id = ? AND kind = 'movie' AND metadata_source IS NULL AND match_locked = 0",
  ).all(libraryId) as { id: number; path: string; title: string; year: number | null }[];
  const byPath = new Map(files.map(found => [found.file, found]));
  const rename = db.prepare('UPDATE items SET title = ?, sort_title = ?, year = ?, metadata_checked_at = NULL WHERE id = ?');
  for (const row of rows) {
    const found = byPath.get(row.path);
    if (!found) continue;
    const parsed = movieName(found);
    if (parsed.title !== row.title || parsed.year !== row.year) rename.run(parsed.title, sortTitle(parsed.title), parsed.year, row.id);
  }
}

/** The same for shows, whose names come from their folder (`From Scratch 2022 S01 COMPLETE`). */
function renameUnmatchedShows(db: Db, libraryId: number): void {
  const rows = db.prepare(
    "SELECT id, folder, title, year FROM items WHERE library_id = ? AND kind = 'show' AND metadata_source IS NULL AND match_locked = 0 AND folder IS NOT NULL",
  ).all(libraryId) as { id: number; folder: string; title: string; year: number | null }[];
  const rename = db.prepare('UPDATE items SET title = ?, sort_title = ?, year = ?, metadata_checked_at = NULL WHERE id = ?');
  for (const row of rows) {
    const parsed = parseTitle(path.basename(row.folder));
    if (parsed.title !== row.title || parsed.year !== row.year) rename.run(parsed.title, sortTitle(parsed.title), parsed.year, row.id);
  }
}

/** When a video was published: yt-dlp's `.info.json` beside it, a date in its name, or the file's own date. */
async function publishedAt(found: FoundFile, siblings: string[]): Promise<number> {
  const stem = path.parse(found.file).name;
  const info = siblings.find(name => name === `${stem}.info.json`);
  if (info) {
    try {
      const text = await fs.readFile(path.join(path.dirname(found.file), info), 'utf8');
      const match = /"upload_date"\s*:\s*"(\d{4})(\d{2})(\d{2})"/.exec(text);
      if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    } catch {
      // Unreadable: fall back to the name or the file.
    }
  }
  return dateInName(found.relative.at(-1)!) ?? found.mtime;
}

/**
 * Numbers the episodes of a show folder whose names have no S01E01, folder by
 * folder (a season folder, or the show's own):
 * - When most of them carry a number (`Pocket Monsters 145`, `Part 2`), that's
 *   the episode, in the folder's season or season 1; specials go to season 0.
 * - When few do and the folder has no S01E01 names at all, as with a YouTube
 *   channel's downloads, they're ordered by when they were published: the year
 *   is the season (or the season folder's number) and the order the episode.
 * Anything else, or a number another episode already has, is skipped with a reason.
 */
async function numberLooseEpisodes(files: FoundFile[], folders: Map<string, string[]>): Promise<Map<string, ParsedEpisode | { skipped: string }>> {
  const groups = new Map<string, { strict: Set<string>; loose: FoundFile[] }>();
  for (const found of files) {
    if (found.relative.length < 2) continue;
    const dir = path.dirname(found.file);
    const group = groups.get(dir) ?? { strict: new Set<string>(), loose: [] };
    groups.set(dir, group);
    const strict = parseEpisode(found.relative.at(-1)!);
    if (strict) group.strict.add(`${strict.season}:${strict.episode}`);
    else group.loose.push(found);
  }
  const numbered = new Map<string, ParsedEpisode | { skipped: string }>();
  for (const [dir, group] of groups) {
    if (!group.loose.length) continue;
    const sample = group.loose[0]!;
    const seasonFolder = sample.relative.length > 2 ? parseSeasonFolder(sample.relative.at(-2)!) : null;
    const parsed = group.loose.map(found => ({ found, loose: parseLooseEpisode(found.relative.at(-1)!), special: isSpecial(found.relative.at(-1)!) }));
    const withNumbers = parsed.filter(entry => entry.loose || entry.special).length;
    if (!group.strict.size && withNumbers * 2 < parsed.length) {
      const dated = await Promise.all(group.loose.map(async found => ({ found, at: await publishedAt(found, folders.get(dir) ?? []) })));
      dated.sort((a, b) => a.at - b.at || a.found.file.localeCompare(b.found.file));
      const counts = new Map<number, number>();
      for (const { found, at } of dated) {
        const season = seasonFolder ?? new Date(at).getUTCFullYear();
        const episode = (counts.get(season) ?? 0) + 1;
        counts.set(season, episode);
        numbered.set(found.file, { season, episode, title: titleFromName(found.relative.at(-1)!) });
      }
      continue;
    }
    const taken = new Set(group.strict);
    let specials = 0;
    // Numbered first, so a special without a number can't take a number one of them has.
    parsed.sort((a, b) => Number(!a.loose) - Number(!b.loose) || a.found.file.localeCompare(b.found.file));
    for (const { found, loose, special } of parsed) {
      const name = found.relative.at(-1)!;
      const season = special ? 0 : seasonFolder ?? 1;
      let episode = loose?.episode ?? null;
      if (special && episode === null) {
        do episode = ++specials; while (taken.has(`0:${episode}`));
      }
      if (episode === null) {
        numbered.set(found.file, { skipped: 'no episode number in the name' });
        continue;
      }
      const key = `${season}:${episode}`;
      if (taken.has(key)) {
        numbered.set(found.file, { skipped: `another file is already ${season === 0 ? 'special' : 'episode'} ${episode}` });
        continue;
      }
      taken.add(key);
      // Outside a season folder, a plain number counts through the whole show; it's placed in a season once the show's season sizes are known.
      const absolute = !special && seasonFolder === null && loose ? episode : undefined;
      numbered.set(found.file, { season, episode, title: loose?.title ?? (special ? titleFromName(name) : null), ...(absolute ? { absolute } : {}) });
    }
  }
  return numbered;
}

/** Where a scan is: files handled of all found, and the one being read. */
export type ScanProgress = (done: number, total: number, current: string | null) => void;

export async function scanLibrary(db: Db, library: Library, ffprobePath: string, onProgress: ScanProgress = () => {}, cache: FolderCache | null = null): Promise<ScanResult> {
  try {
    if (!(await fs.stat(library.path)).isDirectory()) throw new Error();
  } catch {
    throw new Error(`Library folder ${library.path} is missing or not a folder.`);
  }
  const { files, folders } = await walk(library.path, cache);
  const sidecars = (id: number, file: string) => syncSidecars(db, id, file, folders.get(path.dirname(file)) ?? []);
  const existing = new Map(
    (db.prepare("SELECT id, path, size, mtime, added_at FROM items WHERE library_id = ? AND kind != 'show'").all(library.id) as unknown as ExistingRow[]).map(row => [row.path, row]),
  );
  const result: ScanResult = { added: 0, updated: 0, removed: 0, skipped: [] };
  const loose = library.kind === 'shows' ? await numberLooseEpisodes(files, folders) : new Map<string, ParsedEpisode | { skipped: string }>();
  const seen = new Set<string>();
  const now = Date.now();
  const setAddedAt = db.prepare('UPDATE items SET added_at = ? WHERE id = ?');

  // New and changed files are read by ffprobe a few at a time first, which is most of a scan's time.
  const changed = files.filter(found => {
    const previous = existing.get(found.file);
    if (previous && previous.size === found.size && previous.mtime === found.mtime) return false;
    if (library.kind === 'movies') return true;
    if (found.relative.length < 2) return false;
    const fallback = loose.get(found.file);
    return !!parseEpisode(found.relative.at(-1)!) || (!!fallback && 'season' in fallback);
  });
  const probes = new Map<string, MediaInfo | null>();
  let read = 0;
  onProgress(0, changed.length, null);
  await pool(changed, PROBE_CONCURRENCY, async found => {
    onProgress(read, changed.length, path.basename(found.file));
    probes.set(found.file, await probe(ffprobePath, found.file));
    read++;
  });
  const probeOf = async (file: string) => (probes.has(file) ? probes.get(file)! : probe(ffprobePath, file));

  for (const found of files) {
    seen.add(found.file);
    const previous = existing.get(found.file);
    if (previous && previous.size === found.size && previous.mtime === found.mtime) {
      // Titles from before Kino read file dates (or whose file date changed) get the file's date.
      if (previous.added_at !== found.addedAt) setAddedAt.run(found.addedAt, previous.id);
      sidecars(previous.id, found.file);
      continue;
    }

    if (library.kind === 'movies') {
      const parsed = movieName(found);
      const info = await probeOf(found.file);
      if (previous) {
        // A replaced file (an upgrade, say) counts as newly added.
        db.prepare('UPDATE items SET size = ?, mtime = ?, duration = ?, container = ?, media_info = ?, added_at = ? WHERE id = ?').run(found.size, found.mtime, ...probed(info), found.addedAt, previous.id);
        sidecars(previous.id, found.file);
        result.updated++;
      } else {
        const inserted = db.prepare(
          "INSERT INTO items (library_id, kind, title, sort_title, year, path, folder, size, mtime, duration, container, media_info, added_at) VALUES (?, 'movie', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(library.id, parsed.title, sortTitle(parsed.title), parsed.year, found.file, path.dirname(found.file), found.size, found.mtime, ...probed(info), found.addedAt);
        sidecars(Number(inserted.lastInsertRowid), found.file);
        result.added++;
      }
      continue;
    }

    if (found.relative.length < 2) {
      result.skipped.push(found.relative.join('/') + ' (episodes go inside a show folder)');
      continue;
    }
    const fallback = loose.get(found.file);
    const strict = parseEpisode(found.relative.at(-1)!);
    const episode = strict ?? (fallback && 'season' in fallback ? fallback : null);
    if (!episode) {
      result.skipped.push(`${found.relative.join('/')} (${fallback && 'skipped' in fallback ? fallback.skipped : 'no episode number in the name'})`);
      continue;
    }
    const seasonFromFolder = strict && found.relative.length > 2 ? parseSeasonFolder(found.relative.at(-2)!) : null;
    const showFolder = path.join(library.path, found.relative[0]!);
    const showId = ensureShow(db, library.id, showFolder, found.relative[0]!, now);
    if (episode.absolute) Object.assign(episode, placeAbsolute(episode.absolute, seasonSizes(db, showId)));
    const season = seasonFromFolder ?? episode.season;
    const title = episode.title ?? `Episode ${episode.episode}`;
    const info = await probeOf(found.file);
    if (previous) {
      db.prepare('UPDATE items SET parent_id = ?, season = ?, episode = ?, absolute_episode = ?, size = ?, mtime = ?, duration = ?, container = ?, media_info = ?, added_at = ? WHERE id = ?').run(
        showId, season, episode.episode, episode.absolute ?? null, found.size, found.mtime, ...probed(info), found.addedAt, previous.id,
      );
      sidecars(previous.id, found.file);
      result.updated++;
    } else {
      const inserted = db.prepare(
        "INSERT INTO items (library_id, kind, parent_id, title, sort_title, season, episode, absolute_episode, path, folder, size, mtime, duration, container, media_info, added_at) VALUES (?, 'episode', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(library.id, showId, title, sortTitle(title), season, episode.episode, episode.absolute ?? null, found.file, path.dirname(found.file), found.size, found.mtime, ...probed(info), found.addedAt);
      sidecars(Number(inserted.lastInsertRowid), found.file);
      result.added++;
    }
  }

  transaction(db, () => {
    // Unchanged files numbered by date move along when an older video arrives; ones numbered straight through follow the show's seasons.
    const renumber = db.prepare('UPDATE items SET season = ?, episode = ?, absolute_episode = ? WHERE id = ? AND (season IS NOT ? OR episode IS NOT ? OR absolute_episode IS NOT ?)');
    const parentOf = db.prepare('SELECT parent_id FROM items WHERE id = ?');
    for (const [file, numbering] of loose) {
      const row = existing.get(file);
      if (!row || !('season' in numbering)) continue;
      const parent = (parentOf.get(row.id) as { parent_id: number | null } | undefined)?.parent_id ?? null;
      const { season, episode } = numbering.absolute && parent ? placeAbsolute(numbering.absolute, seasonSizes(db, parent)) : numbering;
      const absolute = numbering.absolute ?? null;
      renumber.run(season, episode, absolute, row.id, season, episode, absolute);
    }
    for (const [file, row] of existing) {
      if (!seen.has(file)) {
        db.prepare('DELETE FROM items WHERE id = ?').run(row.id);
        result.removed++;
      }
    }
    if (library.kind === 'shows') {
      // A show is as new as its newest episode.
      db.prepare(
        "UPDATE items SET added_at = (SELECT MAX(e.added_at) FROM items e WHERE e.parent_id = items.id) WHERE library_id = ? AND kind = 'show' AND EXISTS (SELECT 1 FROM items e WHERE e.parent_id = items.id)",
      ).run(library.id);
      result.removed += Number(
        db.prepare("DELETE FROM items WHERE library_id = ? AND kind = 'show' AND NOT EXISTS (SELECT 1 FROM items e WHERE e.parent_id = items.id)").run(library.id).changes,
      );
    }
    if (library.kind === 'movies') renameUnmatched(db, library.id, files);
    else renameUnmatchedShows(db, library.id);
    db.prepare('UPDATE libraries SET last_scan_at = ? WHERE id = ?').run(Date.now(), library.id);
  });
  await syncTrailers(db, library);
  await markChangedNfos(db, library);
  return result;
}

/** The newest modification time among the files that exist, or null if none do. */
async function newestMtime(files: string[]): Promise<number | null> {
  let newest: number | null = null;
  for (const file of files) {
    try {
      const stat = await fs.stat(file);
      if (stat.isFile()) newest = Math.max(newest ?? 0, Math.floor(stat.mtimeMs));
    } catch {
      // Not there.
    }
  }
  return newest;
}

/**
 * Queues a fresh metadata lookup for every title whose NFO files appeared,
 * changed or went away since the last scan (a show counts its episodes' NFOs).
 */
async function markChangedNfos(db: Db, library: Library): Promise<void> {
  const titles = db.prepare("SELECT id, kind, path, folder, nfo_mtime FROM items WHERE library_id = ? AND kind IN ('movie', 'show')").all(library.id) as {
    id: number; kind: 'movie' | 'show'; path: string | null; folder: string | null; nfo_mtime: number | null;
  }[];
  for (const title of titles) {
    const ownFolder = title.folder && path.resolve(title.folder) !== path.resolve(library.path) ? title.folder : null;
    const files = nfoCandidates(title.kind, title.path, ownFolder);
    if (title.kind === 'show') {
      for (const episode of db.prepare("SELECT path FROM items WHERE parent_id = ? AND kind = 'episode' AND path IS NOT NULL").all(title.id) as { path: string }[]) {
        files.push(...nfoCandidates('episode', episode.path, null));
      }
    }
    const stamp = await newestMtime(files);
    if (stamp !== title.nfo_mtime) db.prepare('UPDATE items SET nfo_mtime = ?, metadata_checked_at = NULL WHERE id = ?').run(stamp, title.id);
  }
}

/** A show's season sizes from its source, if it has been matched. */
function seasonSizes(db: Db, showId: number): Record<number, number> | null {
  const row = db.prepare('SELECT season_sizes FROM items WHERE id = ?').get(showId) as { season_sizes: string | null } | undefined;
  try {
    return row?.season_sizes ? JSON.parse(row.season_sizes) as Record<number, number> : null;
  } catch {
    return null;
  }
}

function ensureShow(db: Db, libraryId: number, folder: string, folderName: string, now: number): number {
  const row = db.prepare("SELECT id FROM items WHERE library_id = ? AND kind = 'show' AND folder = ?").get(libraryId, folder) as { id: number } | undefined;
  if (row) return row.id;
  const parsed = parseTitle(folderName);
  const result = db
    .prepare("INSERT INTO items (library_id, kind, title, sort_title, year, folder, added_at) VALUES (?, 'show', ?, ?, ?, ?, ?)")
    .run(libraryId, parsed.title, sortTitle(parsed.title), parsed.year, folder, now);
  return Number(result.lastInsertRowid);
}
