/** Music and audiobooks: browsing, streaming, covers and listening progress. */
import path from 'node:path';
import { canSeeLibrary } from '../access.ts';
import type { User } from '../auth.ts';
import { convertedAudio, playsNatively } from '../audio.ts';
import type { Context } from '../context.ts';
import { HttpError, readJson, sendFile, sendJson } from '../http.ts';
import { artistTracks, audioOwner, bookLibrary, continueListening, getAlbum, getArtist, getBook, musicLibrary, recentAlbums, saveBookProgress, searchAudio } from '../listening.ts';

export function audioRoutes(ctx: Context): void {
  const { db, router, libraries, config } = ctx;
  /** Hidden and missing look the same to a restricted user: not found. */
  const visible = (user: User, libraryId: number | null): number => {
    if (libraryId === null || !canSeeLibrary(user, libraryId)) throw new HttpError(404, 'Not found.');
    return libraryId;
  };
  const audioLibrary = (user: User, value: string | undefined, kind: 'music' | 'audiobooks') => {
    const library = libraries.get(ctx.idParam(value));
    if (!library || library.kind !== kind) throw new HttpError(404, 'Not found.');
    visible(user, library.id);
    return library;
  };

  router.add('GET', '/api/libraries/:id/music', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, musicLibrary(db, audioLibrary(user, params.id, 'music').id));
  });

  router.add('GET', '/api/libraries/:id/books', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, bookLibrary(db, user, audioLibrary(user, params.id, 'audiobooks').id));
  });

  router.add('GET', '/api/albums/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const album = getAlbum(db, user, ctx.idParam(params.id));
    if (!album) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, album);
  });

  router.add('GET', '/api/artists/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const artist = getArtist(db, user, ctx.idParam(params.id));
    if (!artist) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, { ...artist, tracks: artistTracks(db, user, artist.artist.id) });
  });

  router.add('GET', '/api/books/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const book = getBook(db, user, ctx.idParam(params.id));
    if (!book) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, book);
  });

  router.add('PUT', '/api/books/:id/progress', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    visible(user, audioOwner(db, 'books', id));
    const body = await readJson(req);
    const position = Number(body.position);
    if (!Number.isFinite(position) || position < 0 || position > 1e7) throw new HttpError(400, 'Send the position in seconds.');
    if (body.finished !== undefined && typeof body.finished !== 'boolean') throw new HttpError(400, 'finished is true or false.');
    saveBookProgress(db, user.id, id, position, body.finished as boolean | undefined);
    sendJson(res, 200, getBook(db, user, id)!.progress);
  });

  router.add('GET', '/api/listening', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, { books: continueListening(db, user), albums: recentAlbums(db, user) });
  });

  router.add('GET', '/api/search/audio', (req, res) => {
    const { user } = ctx.requireUser(req);
    const query = new URL(req.url ?? '/', 'http://local').searchParams.get('q')?.trim() ?? '';
    sendJson(res, 200, query ? searchAudio(db, user, query.slice(0, 100)) : { albums: [], artists: [], books: [] });
  });

  /** Sends an audio file as it is, or an MP3 copy when browsers can't play it. */
  const stream = async (req: Parameters<typeof sendFile>[0], res: Parameters<typeof sendFile>[1], name: string, file: { path: string; codec: string | null }) => {
    if (playsNatively(file.path, file.codec)) return sendFile(req, res, file.path, 'private, max-age=3600');
    let converted;
    try {
      converted = await convertedAudio(config.ffmpegPath, config.transcodeDir, name, file.path);
    } catch (error) {
      throw new HttpError(415, (error as Error).message);
    }
    await sendFile(req, res, converted, 'private, max-age=3600');
  };

  router.add('GET', '/api/tracks/:id/stream', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const track = db.prepare('SELECT library_id, path, codec FROM tracks WHERE id = ?').get(id) as { library_id: number; path: string; codec: string | null } | undefined;
    visible(user, track?.library_id ?? null);
    await stream(req, res, `track-${id}`, track!);
  });

  router.add('GET', '/api/book-files/:id/stream', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const file = db.prepare('SELECT b.library_id, f.path, f.codec FROM book_files f JOIN books b ON b.id = f.book_id WHERE f.id = ?').get(id) as { library_id: number; path: string; codec: string | null } | undefined;
    visible(user, file?.library_id ?? null);
    await stream(req, res, `book-file-${id}`, file!);
  });

  router.add('GET', '/api/audio-art/:name', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const name = /^(album|artist|book)-(\d{1,12})\.[0-9a-f]{12}\.jpg$/.exec(params.name ?? '');
    if (!name) throw new HttpError(404, 'Not found.');
    // A cover is as private as its library.
    visible(user, audioOwner(db, `${name[1] as 'album' | 'artist' | 'book'}s`, Number(name[2])));
    await sendFile(req, res, path.join(libraries.audio.artDir, params.name!), 'private, max-age=31536000, immutable');
  });
}
