/**
 * What music and audiobook pages show: albums, artists, tracks and books,
 * limited to the libraries a user may see. Ratings don't apply here (music
 * and books carry none), so a restricted profile sees whichever audio
 * libraries it is given.
 */
import type { User } from './auth.ts';
import type { Db } from './db.ts';

export interface AlbumView {
  id: number;
  title: string;
  year: number | null;
  artist: { id: number; name: string };
  cover: string | null;
  trackCount: number;
  duration: number;
  genres: string[];
  addedAt: number;
}

export interface ArtistView {
  id: number;
  name: string;
  image: string | null;
  albumCount: number;
}

export interface TrackView {
  id: number;
  title: string;
  /** The track's own artist, else the album's. */
  artist: string;
  disc: number | null;
  track: number | null;
  duration: number | null;
  album: { id: number; title: string; cover: string | null };
}

export interface BookView {
  id: number;
  title: string;
  author: string | null;
  narrator: string | null;
  year: number | null;
  cover: string | null;
  duration: number | null;
  addedAt: number;
  progress: { position: number; finished: boolean; updatedAt: number } | null;
}

export interface BookDetail extends BookView {
  libraryId: number;
  overview: string | null;
  genres: string[];
  files: { id: number; offset: number; duration: number | null }[];
  chapters: { title: string; start: number }[];
}

/** An SQL condition (starting with ` AND`, or empty) limiting `alias.library_id` to what `user` may see. */
function libraryScope(user: User, alias: string): string {
  if (user.isAdmin || !user.libraries) return '';
  const ids = user.libraries.filter(id => Number.isSafeInteger(id) && id > 0);
  return ids.length ? ` AND ${alias}.library_id IN (${ids.join(',')})` : ' AND 0';
}

const art = (name: string | null) => (name ? `/api/audio-art/${encodeURIComponent(name)}` : null);
/** Genres as stored, leaving out ones that say nothing ("Audiobook" on an audiobook). */
const genres = (value: string | null): string[] => {
  try {
    return value ? (JSON.parse(value) as string[]).filter(genre => !/^(audio ?books?|spoken( word)?|other|unknown)$/i.test(genre.trim())) : [];
  } catch {
    return [];
  }
};

const ALBUM_SELECT = `
  SELECT a.id, a.title, a.year, a.cover, a.genres, a.added_at, r.id AS artist_id, r.name AS artist_name,
    (SELECT COUNT(*) FROM tracks t WHERE t.album_id = a.id) AS track_count,
    (SELECT COALESCE(SUM(t.duration), 0) FROM tracks t WHERE t.album_id = a.id) AS duration
  FROM albums a JOIN artists r ON r.id = a.artist_id`;

interface AlbumRow {
  id: number; title: string; year: number | null; cover: string | null; genres: string | null; added_at: number;
  artist_id: number; artist_name: string; track_count: number; duration: number;
}

const albumView = (row: AlbumRow): AlbumView => ({
  id: row.id,
  title: row.title,
  year: row.year,
  artist: { id: row.artist_id, name: row.artist_name },
  cover: art(row.cover),
  trackCount: row.track_count,
  duration: row.duration,
  genres: genres(row.genres),
  addedAt: row.added_at,
});

export function musicLibrary(db: Db, libraryId: number): { recent: AlbumView[]; albums: AlbumView[]; artists: ArtistView[] } {
  const albums = (db.prepare(`${ALBUM_SELECT} WHERE a.library_id = ? ORDER BY r.sort_name, a.year, a.sort_title`).all(libraryId) as unknown as AlbumRow[]).map(albumView);
  const artists = (db.prepare(
    `SELECT r.id, r.name, r.image, (SELECT a.cover FROM albums a WHERE a.artist_id = r.id AND a.cover != '' ORDER BY a.added_at DESC LIMIT 1) AS cover,
       (SELECT COUNT(*) FROM albums a WHERE a.artist_id = r.id) AS album_count
     FROM artists r WHERE r.library_id = ? ORDER BY r.sort_name`,
  ).all(libraryId) as { id: number; name: string; image: string | null; cover: string | null; album_count: number }[]).map(row => ({
    id: row.id,
    name: row.name,
    image: art(row.image || row.cover),
    albumCount: row.album_count,
  }));
  const recent = [...albums].sort((a, b) => b.addedAt - a.addedAt).slice(0, 20);
  return { recent, albums, artists };
}

export function getAlbum(db: Db, user: User, id: number): { album: AlbumView; tracks: TrackView[]; more: AlbumView[] } | null {
  const row = db.prepare(`${ALBUM_SELECT} WHERE a.id = ?${libraryScope(user, 'a')}`).get(id) as unknown as AlbumRow | undefined;
  if (!row) return null;
  const album = albumView(row);
  const tracks = (db.prepare('SELECT id, title, artist, disc, track, duration FROM tracks WHERE album_id = ? ORDER BY COALESCE(disc, 1), track IS NULL, track, path').all(id) as {
    id: number; title: string; artist: string | null; disc: number | null; track: number | null; duration: number | null;
  }[]).map(track => ({ ...track, artist: track.artist ?? album.artist.name, album: { id: album.id, title: album.title, cover: album.cover } }));
  const more = (db.prepare(`${ALBUM_SELECT} WHERE a.artist_id = ? AND a.id != ? ORDER BY a.year DESC, a.sort_title`).all(row.artist_id, id) as unknown as AlbumRow[]).map(albumView);
  return { album, tracks, more };
}

export function getArtist(db: Db, user: User, id: number): { artist: ArtistView; albums: AlbumView[] } | null {
  const row = db.prepare(`SELECT r.id, r.name, r.image FROM artists r WHERE r.id = ?${libraryScope(user, 'r')}`).get(id) as { id: number; name: string; image: string | null } | undefined;
  if (!row) return null;
  const albums = (db.prepare(`${ALBUM_SELECT} WHERE a.artist_id = ? ORDER BY a.year DESC, a.sort_title`).all(id) as unknown as AlbumRow[]).map(albumView);
  return { artist: { id: row.id, name: row.name, image: art(row.image) ?? albums.find(album => album.cover)?.cover ?? null, albumCount: albums.length }, albums };
}

/** Every track of an artist, album by album, newest album first: for "Play all" and shuffle. */
export function artistTracks(db: Db, user: User, id: number): TrackView[] {
  const albums = getArtist(db, user, id)?.albums ?? [];
  return albums.flatMap(album => getAlbum(db, user, album.id)?.tracks ?? []);
}

const BOOK_SELECT = `
  SELECT b.id, b.library_id, b.title, b.author, b.narrator, b.year, b.cover, b.duration, b.added_at, b.overview, b.genres,
    p.position, p.finished, p.updated_at
  FROM books b LEFT JOIN book_progress p ON p.book_id = b.id AND p.user_id = :user`;

interface BookRow {
  id: number; library_id: number; title: string; author: string | null; narrator: string | null; year: number | null; cover: string | null;
  duration: number | null; added_at: number; overview: string | null; genres: string | null;
  position: number | null; finished: number | null; updated_at: number | null;
}

const bookView = (row: BookRow): BookView => ({
  id: row.id,
  title: row.title,
  author: row.author,
  narrator: row.narrator,
  year: row.year,
  cover: art(row.cover),
  duration: row.duration,
  addedAt: row.added_at,
  progress: row.position === null ? null : { position: row.position, finished: row.finished === 1, updatedAt: row.updated_at ?? 0 },
});

export function bookLibrary(db: Db, user: User, libraryId: number): { listening: BookView[]; recent: BookView[]; books: BookView[] } {
  const books = (db.prepare(`${BOOK_SELECT} WHERE b.library_id = :library ORDER BY COALESCE(b.author, ''), b.sort_title`).all({ user: user.id, library: libraryId }) as unknown as BookRow[]).map(bookView);
  return {
    listening: books.filter(book => book.progress && !book.progress.finished && book.progress.position > 0).sort((a, b) => b.progress!.updatedAt - a.progress!.updatedAt),
    recent: [...books].sort((a, b) => b.addedAt - a.addedAt).slice(0, 20),
    books,
  };
}

/** The newest albums across the music libraries someone may see. */
export function recentAlbums(db: Db, user: User, limit = 20): AlbumView[] {
  return (db.prepare(`${ALBUM_SELECT} WHERE 1${libraryScope(user, 'a')} ORDER BY a.added_at DESC LIMIT ?`).all(limit) as unknown as AlbumRow[]).map(albumView);
}

/** Books someone has started and not finished, across the libraries they may see, most recent first. */
export function continueListening(db: Db, user: User, limit = 20): BookView[] {
  return (db.prepare(`${BOOK_SELECT} WHERE p.finished = 0 AND p.position > 0${libraryScope(user, 'b')} ORDER BY p.updated_at DESC LIMIT :limit`).all({ user: user.id, limit }) as unknown as BookRow[]).map(bookView);
}

export function getBook(db: Db, user: User, id: number): BookDetail | null {
  const row = db.prepare(`${BOOK_SELECT} WHERE b.id = :id${libraryScope(user, 'b')}`).get({ user: user.id, id }) as unknown as BookRow | undefined;
  if (!row) return null;
  return {
    ...bookView(row),
    libraryId: row.library_id,
    overview: row.overview,
    genres: genres(row.genres),
    files: db.prepare('SELECT id, offset, duration FROM book_files WHERE book_id = ? ORDER BY position').all(id) as BookDetail['files'],
    chapters: db.prepare('SELECT title, start FROM book_chapters WHERE book_id = ? ORDER BY position').all(id) as BookDetail['chapters'],
  };
}

/** Saves where someone is in a book. Within the last half minute (closing credits, as it were) counts as finished. */
export function saveBookProgress(db: Db, userId: number, bookId: number, position: number, finished?: boolean): void {
  const duration = (db.prepare('SELECT duration FROM books WHERE id = ?').get(bookId) as { duration: number | null } | undefined)?.duration ?? null;
  const done = finished ?? (duration !== null && position >= duration - 30);
  db.prepare(
    'INSERT INTO book_progress (user_id, book_id, position, finished, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, book_id) DO UPDATE SET position = excluded.position, finished = excluded.finished, updated_at = excluded.updated_at',
  ).run(userId, bookId, position, done ? 1 : 0, Date.now());
}

export function searchAudio(db: Db, user: User, query: string): { albums: AlbumView[]; artists: ArtistView[]; books: BookView[] } {
  const like = `%${query.replace(/[%_\\]/g, match => `\\${match}`)}%`;
  const albums = (db.prepare(`${ALBUM_SELECT} WHERE (a.title LIKE :like ESCAPE '\\' OR r.name LIKE :like ESCAPE '\\')${libraryScope(user, 'a')} ORDER BY a.sort_title LIMIT 24`).all({ like }) as unknown as AlbumRow[]).map(albumView);
  const artists = (db.prepare(`SELECT r.id, r.name, r.image, (SELECT a.cover FROM albums a WHERE a.artist_id = r.id AND a.cover != '' ORDER BY a.added_at DESC LIMIT 1) AS cover, (SELECT COUNT(*) FROM albums a WHERE a.artist_id = r.id) AS album_count FROM artists r WHERE r.name LIKE :like ESCAPE '\\'${libraryScope(user, 'r')} ORDER BY r.sort_name LIMIT 12`).all({ like }) as {
    id: number; name: string; image: string | null; cover: string | null; album_count: number;
  }[]).map(row => ({ id: row.id, name: row.name, image: art(row.image || row.cover), albumCount: row.album_count }));
  const books = (db.prepare(`${BOOK_SELECT} WHERE (b.title LIKE :like ESCAPE '\\' OR b.author LIKE :like ESCAPE '\\' OR b.narrator LIKE :like ESCAPE '\\')${libraryScope(user, 'b')} ORDER BY b.sort_title LIMIT 24`).all({ user: user.id, like }) as unknown as BookRow[]).map(bookView);
  return { albums, artists, books };
}

/** The library an album, artist, book, track or book file belongs to, for access checks on art and streams. */
export function audioOwner(db: Db, table: 'albums' | 'artists' | 'books' | 'tracks', id: number): number | null {
  return (db.prepare(`SELECT library_id FROM ${table} WHERE id = ?`).get(id) as { library_id: number } | undefined)?.library_id ?? null;
}
