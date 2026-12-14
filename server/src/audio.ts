/**
 * Music and audiobook libraries.
 *
 * Music is read from its tags (artist, album artist, album, track and disc
 * numbers, year, genre), falling back on the usual folder layout
 * (`Artist/Album (Year)/01 - Title.flac`) for files without them. Tracks group
 * into albums by album artist and album title, so a compilation's tracks stay
 * together however many artists sing on it.
 *
 * An audiobook is a folder of audio files (`Author/Title/…`, with `CD 1`,
 * `Disc 2` or `Part 3` folders folded into the book), or one file on its own
 * when a folder holds several single-file books (`.m4b`). A book's files play
 * as one long recording: positions and chapters run across all of them.
 * Chapters come from the files' own chapter marks, else each file of a
 * multi-file book is a chapter.
 *
 * Covers come from an image in the folder (`cover.jpg`, `folder.jpg`…), else
 * from art embedded in the first file, and are re-encoded by ffmpeg into
 * Kino's own copy. Like the video scan, unchanged files (same size and
 * modification time) are not read again, and titles are dated by when their
 * files arrived (see {@link fileAddedAt}).
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { applyAudioEdits, applyLibraryEdits } from './audio-metadata.ts';
import type { Db } from './db.ts';
import { sortTitle } from './parse.ts';
import type { Library, ScanResult } from './scanner.ts';
import { fileAddedAt } from './scanner.ts';

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.m4b', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav', '.wma', '.aif', '.aiff', '.ape', '.wv', '.mka']);
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'poster'];
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const IGNORED_FOLDERS = /^(@eadir|#recycle|\.\w+|lost\+found)$/i;
/** Folders that hold part of a book rather than a book of their own. */
const PART_FOLDER = /^(cd|disc|disk|part|pt\.?|volume|vol\.?)\s*\d{1,3}\b/i;
/** Codecs every current browser plays from the file as it is; the rest are converted to MP3 first. */
const NATIVE_CODECS = new Set(['mp3', 'aac', 'flac', 'opus', 'vorbis', 'pcm_s16le', 'pcm_s24le', 'pcm_u8', 'pcm_f32le']);
const NATIVE_EXTENSIONS = new Set(['.mp3', '.m4a', '.m4b', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav']);
const UNKNOWN_ARTIST = 'Unknown artist';
const FEATURING = /\s+[([]?(?:feat\.?|ft\.?|featuring)\s.*$/i;
/** Placeholders taggers such as MusicBrainz Picard give tracks that belong to no album. */
const NO_ALBUM = /^\[(?:standalone recordings?|non-album tracks?|unknown album)\]$/i;

/** An album's artist without the guests: "Adventure Club feat. Krewella" is Adventure Club's. */
export function mainArtist(name: string): string {
  return name.replace(FEATURING, '').trim() || name;
}

/** An album title, with tagger placeholders for "no album" read as Singles. */
export function albumTitle(title: string): string {
  return NO_ALBUM.test(title.trim()) ? 'Singles' : title;
}

export interface AudioTags {
  title: string | null;
  artist: string | null;
  albumArtist: string | null;
  album: string | null;
  track: number | null;
  disc: number | null;
  year: number | null;
  genre: string | null;
  narrator: string | null;
  description: string | null;
}

export interface AudioProbe {
  duration: number | null;
  codec: string | null;
  tags: AudioTags;
  chapters: { title: string; start: number }[];
  hasCover: boolean;
}

/** Reads ffprobe's JSON for an audio file. Tag names are matched without regard to case (FLAC writes them in capitals). */
export function parseAudioProbe(json: string): AudioProbe {
  type Tags = Record<string, string>;
  const data = JSON.parse(json) as {
    format?: { duration?: string; tags?: Tags };
    streams?: { codec_type?: string; codec_name?: string; disposition?: { attached_pic?: number }; tags?: Tags }[];
    chapters?: { start_time?: string; tags?: Tags }[];
  };
  const streams = data.streams ?? [];
  const audio = streams.find(stream => stream.codec_type === 'audio');
  // Ogg keeps its tags on the stream, the rest on the file.
  const tags: Tags = {};
  for (const source of [audio?.tags, data.format?.tags]) for (const [key, value] of Object.entries(source ?? {})) if (value?.trim()) tags[key.toLowerCase()] = value.trim();
  const text = (...keys: string[]) => keys.map(key => tags[key]).find(Boolean)?.slice(0, 500) ?? null;
  const leading = (value: string | null) => {
    const match = value ? /^\s*(\d{1,4})/.exec(value) : null;
    return match ? Number(match[1]) : null;
  };
  const year = leading(text('date', 'year', 'originaldate', 'tdrc'));
  const duration = Number(data.format?.duration);
  const chapters = (data.chapters ?? [])
    .map((chapter, index) => ({ title: chapter.tags?.title?.trim() || `Chapter ${index + 1}`, start: Number(chapter.start_time) }))
    .filter(chapter => Number.isFinite(chapter.start) && chapter.start >= 0);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    codec: audio?.codec_name ?? null,
    tags: {
      title: text('title'),
      artist: text('artist', 'author'),
      albumArtist: text('album_artist', 'albumartist', 'album artist'),
      album: text('album'),
      track: leading(text('track', 'tracknumber')),
      disc: leading(text('disc', 'discnumber')),
      year: year && year > 1000 && year < 3000 ? year : null,
      genre: text('genre'),
      narrator: text('narrator', 'composer', 'performer'),
      description: text('description', 'comment', 'synopsis'),
    },
    chapters: chapters.length > 1 ? chapters : [],
    hasCover: streams.some(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic === 1),
  };
}

const NO_TAGS: AudioTags = { title: null, artist: null, albumArtist: null, album: null, track: null, disc: null, year: null, genre: null, narrator: null, description: null };

export function probeAudio(ffprobePath: string, file: string): Promise<AudioProbe | null> {
  return new Promise(resolve => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration:format_tags:stream=codec_type,codec_name:stream_disposition=attached_pic:stream_tags', '-show_chapters', '-of', 'json', '-i', file],
      { timeout: 60_000, maxBuffer: 16 << 20, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          resolve(parseAudioProbe(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

/** `01 - Title`, `1-03 Title`, `03. Title`: disc, track and title from a file name. */
export function parseTrackName(name: string): { disc: number | null; track: number | null; title: string } {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const match = /^(?:(\d{1,2})[-.](?=\d))?(\d{1,3})(?:\s*[-.)]\s*|\s+)(.+)$/.exec(base);
  if (!match) return { disc: null, track: null, title: base };
  return { disc: match[1] ? Number(match[1]) : null, track: Number(match[2]), title: match[3]!.trim() };
}

/** `Artist - Album (2001)`, `[2001] Album`, `Album`: the parts of an album or book folder's name. */
export function parseAlbumFolder(name: string): { artist: string | null; title: string; year: number | null } {
  let title = name.replace(/_/g, ' ').trim();
  // Release-group noise: `[FLAC]`, `(320 kbps)`, `{WEB}`.
  title = title.replace(/\s*[[({](?:flac|mp3|aac|alac|ogg|opus|m4b|web|cd|vinyl|\d{2,4}\s?kbps|v0|v2|24[-\s]?bit[^\])}]*|16[-\s]?bit[^\])}]*|unabridged|abridged)[\])}]/gi, '').trim();
  let year: number | null = null;
  const dated = /^\s*[[(](\d{4})[\])]\s*[-.]?\s*|\s*[[(](\d{4})[\])]\s*$/.exec(title);
  if (dated) {
    year = Number(dated[1] ?? dated[2]);
    title = title.replace(dated[0], '').trim();
  }
  const split = / - /.exec(title);
  if (split) return { artist: title.slice(0, split.index).trim() || null, title: title.slice(split.index + 3).trim() || title, year };
  return { artist: null, title: title || name, year };
}

interface FoundAudio {
  file: string;
  /** Path parts below the library folder, file name last. */
  relative: string[];
  size: number;
  mtime: number;
  addedAt: number;
}

async function walkAudio(root: string): Promise<{ files: FoundAudio[]; images: Map<string, string[]> }> {
  const files: FoundAudio[] = [];
  const images = new Map<string, string[]>();
  async function visit(dir: string, parts: string[]): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const pictures = entries.filter(entry => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())).map(entry => entry.name);
    if (pictures.length) images.set(dir, pictures);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_FOLDERS.test(entry.name)) await visit(full, [...parts, entry.name]);
      } else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        const stat = await fs.stat(full);
        files.push({ file: full, relative: [...parts, entry.name], size: stat.size, mtime: Math.floor(stat.mtimeMs), addedAt: fileAddedAt(stat) });
      }
    }
  }
  await visit(root, []);
  files.sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true, sensitivity: 'base' }));
  return { files, images };
}

/**
 * A folder's cover picture: one by the usual names (`cover.jpg`), one named
 * like the book or album (`Lightlark.jpg` beside `Lightlark.m4b`), one with
 * "cover" or "front" in its name, or else the folder's only picture. With
 * `onlyNamed`, for a folder shared by several books, only a name match counts.
 */
export function folderCover(images: Map<string, string[]>, dir: string, hints: string[] = [], onlyNamed = false): string | null {
  const names = images.get(dir) ?? [];
  const base = (name: string) => path.parse(name).name.toLowerCase().trim();
  const wanted = hints.map(hint => hint.toLowerCase().trim()).filter(Boolean);
  const pick = (onlyNamed ? [] : [names.find(name => COVER_NAMES.includes(base(name)))])
    .concat(names.find(name => wanted.includes(base(name))))
    .concat(onlyNamed ? [] : [names.find(name => /\b(cover|front)\b/i.test(base(name))), names.length === 1 ? names[0] : undefined])
    .find(Boolean);
  return pick ? path.join(dir, pick) : null;
}

export interface AudioScanOptions {
  ffprobePath: string;
  /** For covers; null skips them. */
  ffmpegPath: string | null;
  /** Where covers are kept. */
  artDir: string;
  onProgress?: (done: number, total: number, current: string | null, phase?: 'scan' | 'covers') => void;
}

export async function scanAudioLibrary(db: Db, library: Library, options: AudioScanOptions): Promise<ScanResult> {
  const result = await (library.kind === 'music' ? scanMusic(db, library, options) : scanAudiobooks(db, library, options));
  // The dashboard's "Last scan", as for movies and shows.
  db.prepare('UPDATE libraries SET last_scan_at = ? WHERE id = ?').run(Date.now(), library.id);
  return result;
}

async function requireFolder(folder: string): Promise<void> {
  try {
    if (!(await fs.stat(folder)).isDirectory()) throw new Error();
  } catch {
    throw new Error(`The library folder ${folder} is missing or unreadable.`);
  }
}

// ---- Music ------------------------------------------------------------------

async function scanMusic(db: Db, library: Library, options: AudioScanOptions): Promise<ScanResult> {
  await requireFolder(library.path);
  const { files, images } = await walkAudio(library.path);
  const result: ScanResult = { added: 0, updated: 0, removed: 0, skipped: [] };
  const existing = new Map(
    (db.prepare('SELECT id, path, size, mtime, added_at FROM tracks WHERE library_id = ?').all(library.id) as { id: number; path: string; size: number; mtime: number; added_at: number }[]).map(row => [row.path, row]),
  );
  const setAddedAt = db.prepare('UPDATE tracks SET added_at = ? WHERE id = ?');
  const seen = new Set<string>();
  const now = Date.now();
  let done = 0;
  for (const found of files) {
    options.onProgress?.(done++, files.length, path.basename(found.file));
    seen.add(found.file);
    const previous = existing.get(found.file);
    if (previous && previous.size === found.size && previous.mtime === found.mtime) {
      if (previous.added_at !== found.addedAt) setAddedAt.run(found.addedAt, previous.id);
      continue;
    }
    const probed = await probeAudio(options.ffprobePath, found.file);
    const tags = probed?.tags ?? NO_TAGS;
    const fromName = parseTrackName(found.relative.at(-1)!);
    // Artist/Album/track, or Album/track, or a loose track.
    const albumFolder = found.relative.length > 1 ? found.relative.at(-2)! : null;
    const discFolder = albumFolder && PART_FOLDER.test(albumFolder) && found.relative.length > 2;
    const albumName = parseAlbumFolder((discFolder ? found.relative.at(-3) : albumFolder) ?? 'Unknown album');
    const artistFolder = found.relative.length > (discFolder ? 3 : 2) ? found.relative.at(discFolder ? -4 : -3)! : null;
    const albumArtist = mainArtist(tags.albumArtist ?? tags.artist ?? albumName.artist ?? artistFolder ?? UNKNOWN_ARTIST);
    const title = albumTitle(tags.album ?? (albumFolder ? albumName.title : 'Unknown album'));
    const artistId = ensureArtist(db, library.id, albumArtist, now);
    const albumId = ensureAlbum(db, library.id, artistId, title, path.dirname(discFolder ? path.dirname(found.file) : found.file), now);
    if (tags.year ?? albumName.year) db.prepare('UPDATE albums SET year = COALESCE(year, ?) WHERE id = ?').run(tags.year ?? albumName.year, albumId);
    if (tags.genre) db.prepare('UPDATE albums SET genres = COALESCE(genres, ?) WHERE id = ?').run(JSON.stringify(splitGenres(tags.genre)), albumId);
    const discFromFolder = discFolder ? Number(/\d+/.exec(albumFolder!)![0]) : null;
    const values = {
      album: albumId,
      title: tags.title ?? fromName.title,
      artist: tags.artist && tags.artist !== albumArtist ? tags.artist : null,
      disc: tags.disc ?? fromName.disc ?? discFromFolder,
      track: tags.track ?? fromName.track,
      duration: probed?.duration ?? null,
      codec: probed?.codec ?? null,
      size: found.size,
      mtime: found.mtime,
      added: found.addedAt,
    };
    if (previous) {
      db.prepare('UPDATE tracks SET album_id = :album, title = :title, artist = :artist, disc = :disc, track = :track, duration = :duration, codec = :codec, size = :size, mtime = :mtime, added_at = :added WHERE id = :id').run({ ...values, id: previous.id });
      result.updated++;
    } else {
      db.prepare('INSERT INTO tracks (library_id, album_id, title, artist, disc, track, duration, codec, path, size, mtime, added_at) VALUES (:library, :album, :title, :artist, :disc, :track, :duration, :codec, :path, :size, :mtime, :added)').run({
        ...values,
        library: library.id,
        path: found.file,
      });
      result.added++;
    }
    // A changed album may have new art.
    db.prepare("UPDATE albums SET cover = NULL WHERE id = ? AND cover = ''").run(albumId);
  }
  for (const [file, row] of existing) {
    if (seen.has(file)) continue;
    db.prepare('DELETE FROM tracks WHERE id = ?').run(row.id);
    result.removed++;
  }
  db.prepare('DELETE FROM albums WHERE library_id = ? AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = albums.id)').run(library.id);
  db.prepare('DELETE FROM artists WHERE library_id = ? AND NOT EXISTS (SELECT 1 FROM albums a WHERE a.artist_id = artists.id)').run(library.id);
  // An album is as new as its newest track; an artist as their newest album.
  db.prepare('UPDATE albums SET added_at = (SELECT MAX(t.added_at) FROM tracks t WHERE t.album_id = albums.id) WHERE library_id = ?').run(library.id);
  db.prepare('UPDATE artists SET added_at = (SELECT MAX(a.added_at) FROM albums a WHERE a.artist_id = artists.id) WHERE library_id = ?').run(library.id);
  // What an admin set by hand or by Fix match wins over the tags.
  applyLibraryEdits(db, 'album', library.id);

  if (options.ffmpegPath) {
    const albums = db.prepare('SELECT a.id, a.title, a.folder, (SELECT t.path FROM tracks t WHERE t.album_id = a.id ORDER BY t.disc, t.track, t.path LIMIT 1) AS first FROM albums a WHERE a.library_id = ? AND a.cover IS NULL').all(library.id) as { id: number; title: string; folder: string; first: string }[];
    for (const [index, album] of albums.entries()) {
      options.onProgress?.(index, albums.length, album.title, 'covers');
      const hints = [album.title, path.basename(album.folder)];
      const cover = await saveCover(options, `album-${album.id}`, folderCover(images, album.folder, hints) ?? folderCover(images, path.dirname(album.first), hints), album.first);
      db.prepare('UPDATE albums SET cover = ? WHERE id = ?').run(cover ?? '', album.id);
    }
    // An artist's picture: an image in their folder, else their newest album's cover.
    const artists = db.prepare('SELECT id, name FROM artists WHERE library_id = ? AND image IS NULL').all(library.id) as { id: number; name: string }[];
    for (const artist of artists) {
      const folder = path.join(library.path, artist.name);
      const picture = images.has(folder) ? (images.get(folder)!.find(name => /^(artist|folder|photo)\./i.test(name)) ?? null) : null;
      const image = picture ? await saveCover(options, `artist-${artist.id}`, path.join(folder, picture), null) : null;
      db.prepare('UPDATE artists SET image = ? WHERE id = ?').run(image ?? '', artist.id);
    }
  }
  return result;
}

function splitGenres(value: string): string[] {
  return [...new Set(value.split(/\s*[;/,|]\s*/).map(genre => genre.trim()).filter(Boolean))].slice(0, 5);
}

function ensureArtist(db: Db, libraryId: number, name: string, now: number): number {
  const row = db.prepare('SELECT id FROM artists WHERE library_id = ? AND name = ?').get(libraryId, name) as { id: number } | undefined;
  if (row) return row.id;
  return Number(db.prepare('INSERT INTO artists (library_id, name, sort_name, added_at) VALUES (?, ?, ?, ?)').run(libraryId, name, sortTitle(name), now).lastInsertRowid);
}

function ensureAlbum(db: Db, libraryId: number, artistId: number, title: string, folder: string, now: number): number {
  const row = db.prepare('SELECT id FROM albums WHERE library_id = ? AND artist_id = ? AND title = ?').get(libraryId, artistId, title) as { id: number } | undefined;
  if (row) return row.id;
  return Number(db.prepare('INSERT INTO albums (library_id, artist_id, title, sort_title, folder, added_at) VALUES (?, ?, ?, ?, ?, ?)').run(libraryId, artistId, title, sortTitle(title), folder, now).lastInsertRowid);
}

// ---- Audiobooks -------------------------------------------------------------

/** The books in a library: each folder of audio files (with its part folders), or each file where a folder holds several single-file books. */
export function groupBooks(files: { file: string; relative: string[] }[]): Map<string, string[]> {
  const byFolder = new Map<string, { files: string[]; atRoot: boolean }>();
  for (const found of files) {
    let dir = path.dirname(found.file);
    // `Book/CD 1/…` belongs to Book.
    if (found.relative.length > 2 && PART_FOLDER.test(path.basename(dir))) dir = path.dirname(dir);
    if (!byFolder.has(dir)) byFolder.set(dir, { files: [], atRoot: found.relative.length === 1 });
    byFolder.get(dir)!.files.push(found.file);
  }
  const books = new Map<string, string[]>();
  for (const [dir, group] of byFolder) {
    // Files straight in the library folder, or a folder of several .m4b files, are a book each.
    const separate = group.atRoot || (group.files.length > 1 && group.files.every(file => /\.m4b$/i.test(file) && path.dirname(file) === dir));
    if (separate) for (const file of group.files) books.set(file, [file]);
    else books.set(dir, group.files);
  }
  return books;
}

async function scanAudiobooks(db: Db, library: Library, options: AudioScanOptions): Promise<ScanResult> {
  await requireFolder(library.path);
  const { files, images } = await walkAudio(library.path);
  const found = new Map(files.map(file => [file.file, file]));
  const result: ScanResult = { added: 0, updated: 0, removed: 0, skipped: [] };
  const stored = new Map(
    (db.prepare('SELECT f.path, f.size, f.mtime, f.book_id, b.folder FROM book_files f JOIN books b ON b.id = f.book_id WHERE b.library_id = ?').all(library.id) as { path: string; size: number; mtime: number; book_id: number; folder: string }[]).map(row => [row.path, row]),
  );
  const books = groupBooks(files);
  const seen = new Set<string>();
  let done = 0;
  for (const [key, list] of books) {
    options.onProgress?.(done, files.length, path.basename(key));
    done += list.length;
    seen.add(key);
    const row = db.prepare('SELECT id, cover, added_at FROM books WHERE library_id = ? AND folder = ?').get(library.id, key) as { id: number; cover: string | null; added_at: number } | undefined;
    const addedAt = Math.max(...list.map(file => found.get(file)!.addedAt));
    const unchanged = row && list.every(file => {
      const before = stored.get(file);
      return before && before.book_id === row.id && before.size === found.get(file)!.size && before.mtime === found.get(file)!.mtime;
    }) && (db.prepare('SELECT COUNT(*) AS n FROM book_files WHERE book_id = ?').get(row.id) as { n: number }).n === list.length;
    if (unchanged) {
      if (row.added_at !== addedAt) db.prepare('UPDATE books SET added_at = ? WHERE id = ?').run(addedAt, row.id);
      continue;
    }
    const probes: (AudioProbe | null)[] = [];
    for (const file of list) probes.push(await probeAudio(options.ffprobePath, file));
    // Listening order: disc and track tags where every file has them, else the names (already in natural order).
    const order = list.map((file, index) => ({ file, probe: probes[index] ?? null, index }));
    if (order.every(entry => entry.probe?.tags.track)) order.sort((a, b) => (a.probe!.tags.disc ?? 0) - (b.probe!.tags.disc ?? 0) || a.probe!.tags.track! - b.probe!.tags.track! || a.index - b.index);
    const first = order[0]!.probe?.tags ?? NO_TAGS;
    const single = list.length === 1 && key === list[0];
    const folderName = parseAlbumFolder(single ? path.parse(key).name : path.basename(key));
    const relative = path.relative(library.path, key).split(path.sep);
    // Author/Title/ or Author/Series/Title/: the top folder names the author when the tags don't.
    const authorFolder = relative.length > 1 ? relative[0]! : null;
    const title = first.album ?? (single ? first.title : null) ?? folderName.title;
    const author = first.albumArtist ?? first.artist ?? folderName.artist ?? authorFolder;
    let offset = 0;
    const chapters: { title: string; start: number }[] = [];
    const entries = order.map(entry => {
      const start = offset;
      const duration = entry.probe?.duration ?? null;
      for (const chapter of entry.probe?.chapters ?? []) chapters.push({ title: chapter.title, start: start + chapter.start });
      offset += duration ?? 0;
      return { ...entry, start, duration };
    });
    if (!chapters.length && entries.length > 1) {
      for (const entry of entries) chapters.push({ title: entry.probe?.tags.title ?? parseTrackName(path.basename(entry.file)).title, start: entry.start });
    }
    const values = {
      title,
      sort: sortTitle(title),
      author,
      narrator: first.narrator && first.narrator !== author ? first.narrator : null,
      year: first.year ?? folderName.year,
      overview: first.description,
      genres: first.genre ? JSON.stringify(splitGenres(first.genre)) : null,
      duration: offset || null,
      added: addedAt,
    };
    let bookId: number;
    if (row) {
      bookId = row.id;
      db.prepare('UPDATE books SET title = :title, sort_title = :sort, author = :author, narrator = :narrator, year = :year, overview = :overview, genres = :genres, duration = :duration, added_at = :added, cover = NULL WHERE id = :id').run({ ...values, id: bookId });
      db.prepare('DELETE FROM book_files WHERE book_id = ?').run(bookId);
      db.prepare('DELETE FROM book_chapters WHERE book_id = ?').run(bookId);
      // What an admin set by hand or by Fix match wins over the tags, its cover included.
      applyAudioEdits(db, 'book', bookId);
      result.updated++;
    } else {
      // A file moved between books leaves its old book first.
      for (const file of list) db.prepare('DELETE FROM book_files WHERE path = ?').run(file);
      bookId = Number(
        db.prepare('INSERT INTO books (library_id, title, sort_title, author, narrator, year, overview, genres, folder, duration, added_at) VALUES (:library, :title, :sort, :author, :narrator, :year, :overview, :genres, :folder, :duration, :added)').run({
          ...values,
          library: library.id,
          folder: key,
        }).lastInsertRowid,
      );
      result.added++;
    }
    const insertFile = db.prepare('INSERT INTO book_files (book_id, position, offset, duration, codec, path, size, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    entries.forEach((entry, position) => insertFile.run(bookId, position, entry.start, entry.duration, entry.probe?.codec ?? null, entry.file, found.get(entry.file)!.size, found.get(entry.file)!.mtime));
    const insertChapter = db.prepare('INSERT INTO book_chapters (book_id, position, title, start) VALUES (?, ?, ?, ?)');
    chapters.forEach((chapter, position) => insertChapter.run(bookId, position, chapter.title.slice(0, 300), chapter.start));
  }
  for (const book of db.prepare('SELECT id, folder FROM books WHERE library_id = ?').all(library.id) as { id: number; folder: string }[]) {
    if (seen.has(book.folder)) continue;
    db.prepare('DELETE FROM books WHERE id = ?').run(book.id);
    result.removed++;
  }
  if (options.ffmpegPath) {
    const missing = db.prepare('SELECT b.id, b.folder, (SELECT f.path FROM book_files f WHERE f.book_id = b.id ORDER BY f.position LIMIT 1) AS first FROM books b WHERE b.library_id = ? AND b.cover IS NULL').all(library.id) as { id: number; folder: string; first: string | null }[];
    for (const book of missing) {
      const single = !!book.first && book.folder === book.first;
      const dir = single ? path.dirname(book.first!) : book.folder;
      // A book that is one file shares its folder, so only a picture named like it is its own.
      const picture = single ? folderCover(images, dir, [path.parse(book.first!).name], true) : folderCover(images, dir, [path.basename(dir)]);
      const cover = await saveCover(options, `book-${book.id}`, picture, book.first);
      db.prepare('UPDATE books SET cover = ? WHERE id = ?').run(cover ?? '', book.id);
    }
  }
  return result;
}

// ---- Covers -----------------------------------------------------------------

/** Kino's re-encoded copy of a folder picture, else of the art embedded in `audioFile`. Returns its stored name. */
async function saveCover(options: AudioScanOptions, base: string, picture: string | null, audioFile: string | null): Promise<string | null> {
  await fs.mkdir(options.artDir, { recursive: true });
  const temporary = path.join(options.artDir, `${base}.tmp.jpg`);
  for (const source of [picture, audioFile]) {
    if (!source || !(await extractImage(options.ffmpegPath!, source, temporary))) continue;
    const hash = createHash('sha256').update(await fs.readFile(temporary)).digest('hex').slice(0, 12);
    const name = `${base}.${hash}.jpg`;
    await fs.rename(temporary, path.join(options.artDir, name));
    for (const entry of await fs.readdir(options.artDir)) if (entry !== name && entry.startsWith(`${base}.`)) await fs.rm(path.join(options.artDir, entry), { force: true });
    return name;
  }
  await fs.rm(temporary, { force: true });
  return null;
}

/** The first picture in `input` (an image, or an audio file's cover art), scaled and re-encoded as JPEG. */
function extractImage(ffmpegPath: string, input: string, out: string): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(
      ffmpegPath,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', input, '-map', '0:v:0', '-frames:v', '1', '-map_metadata', '-1', '-vf', "scale='min(1000,iw)':-2", '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'image2', '-update', '1', '-y', out],
      { stdio: 'ignore', windowsHide: true, timeout: 60_000 },
    );
    child.on('error', () => resolve(false));
    child.on('close', async code => resolve(code === 0 && (await fs.stat(out).then(stat => stat.size > 0, () => false))));
  });
}

// ---- Playback ---------------------------------------------------------------

/** Whether a browser can play this file as it is; otherwise it is converted to MP3 first. */
export function playsNatively(file: string, codec: string | null): boolean {
  return NATIVE_EXTENSIONS.has(path.extname(file).toLowerCase()) && (codec === null || NATIVE_CODECS.has(codec));
}

const conversions = new Map<string, Promise<void>>();

/**
 * An MP3 copy of an audio file a browser can't play (WMA, APE, ALAC…), made
 * once into the conversion folder (emptied when Kino starts) and then served
 * like any file, so seeking works.
 */
export async function convertedAudio(ffmpegPath: string, dir: string, name: string, file: string): Promise<string> {
  const out = path.join(dir, 'audio', `${name}.mp3`);
  if (await fs.stat(out).then(stat => stat.size > 0, () => false)) return out;
  let pending = conversions.get(out);
  if (!pending) {
    pending = (async () => {
      await fs.mkdir(path.dirname(out), { recursive: true });
      const partial = `${out}.part`;
      const ok = await new Promise<boolean>(resolve => {
        const child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', file, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3', '-y', partial], { stdio: 'ignore', windowsHide: true });
        child.on('error', () => resolve(false));
        child.on('close', code => resolve(code === 0));
      });
      if (!ok) {
        await fs.rm(partial, { force: true });
        throw new Error('This file could not be converted for playback.');
      }
      await fs.rename(partial, out);
    })().finally(() => conversions.delete(out));
    conversions.set(out, pending);
  }
  await pending;
  return out;
}
