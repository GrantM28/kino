/** Music and audiobooks: browsing, streaming, covers and listening progress. */
import path from 'node:path';
import { canSeeLibrary } from '../access.ts';
import type { User } from '../auth.ts';
import { convertedAudio, playsNatively } from '../audio.ts';
import { applyMatch, AudioEditError, type AudioKind, cleanAudioEdits, EDITABLE, fetchPreview, forgetAudioEdits, readAudioEdits, saveAudioEdits, searchAudio as searchAudioSources, searchTitle, storeCover } from '../audio-metadata.ts';
import { imageExtension } from '../metadata.ts';
import { NetworkError } from '../providers/types.ts';
import { logEvent } from '../security.ts';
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

  // ---- Fix match and editing (admins) ----------------------------------------

  const MAX_UPLOAD = 15 * 1024 * 1024;
  const viaEdit = async <T>(run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AudioEditError) throw new HttpError(400, error.message);
      if (error instanceof NetworkError) throw new HttpError(502, `The lookup service didn't answer: ${error.message}`);
      throw error;
    }
  };

  for (const kind of ['album', 'book'] as AudioKind[]) {
    const table = kind === 'album' ? 'albums' : 'books';
    const target = (user: User, raw: string | undefined) => {
      const id = ctx.idParam(raw);
      visible(user, audioOwner(db, table, id));
      return id;
    };
    /** What the editor shows: the values now, which were set here, and what to search for. */
    const editorView = (id: number) => {
      const row = kind === 'album'
        ? db.prepare('SELECT a.title, r.name AS byline, a.year, a.genres, a.cover FROM albums a JOIN artists r ON r.id = a.artist_id WHERE a.id = ?').get(id) as { title: string; byline: string; year: number | null; genres: string | null; cover: string | null }
        : db.prepare('SELECT title, author AS byline, narrator, year, overview, genres, cover FROM books WHERE id = ?').get(id) as { title: string; byline: string | null; narrator: string | null; year: number | null; overview: string | null; genres: string | null; cover: string | null };
      const edits = readAudioEdits(db, kind, id);
      return {
        kind,
        fields: {
          title: row.title,
          author: row.byline,
          narrator: 'narrator' in row ? row.narrator : null,
          year: row.year,
          overview: 'overview' in row ? row.overview : null,
          genres: row.genres ? (JSON.parse(row.genres) as string[]) : [],
        },
        cover: row.cover ? `/api/audio-art/${row.cover}` : null,
        editable: EDITABLE[kind],
        edited: Object.keys(edits).filter(key => key !== 'match'),
        match: edits.match ?? null,
      };
    };

    router.add('GET', `/api/${table}/:id/edit`, (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      sendJson(res, 200, editorView(target(user, params.id)));
    });

    router.add('PUT', `/api/${table}/:id/edit`, async (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      const id = target(user, params.id);
      const changes = await viaEdit(async () => cleanAudioEdits(kind, await readJson(req)));
      saveAudioEdits(db, kind, id, changes);
      logEvent(db, 'metadata_edited', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `${kind} ${id}: ${Object.keys(changes).join(', ')}` });
      sendJson(res, 200, editorView(id));
    });

    // Back to the files: forgets every edit and the match, and reads the files again.
    router.add('DELETE', `/api/${table}/:id/edit`, (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      const id = target(user, params.id);
      forgetAudioEdits(db, kind, id);
      libraries.scan(audioOwner(db, table, id)!);
      sendJson(res, 200, editorView(id));
    });

    router.add('GET', `/api/${table}/:id/match`, async (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      const id = target(user, params.id);
      const view = editorView(id);
      const query = new URL(req.url ?? '/', 'http://kino').searchParams;
      const title = (query.get('title') ?? (kind === 'book' ? searchTitle(view.fields.title, view.fields.author ?? null) : view.fields.title)).trim().slice(0, 200);
      const byline = (query.get('by') ?? view.fields.author ?? '').trim().slice(0, 200);
      if (!title) throw new HttpError(400, 'Enter a title to search for.');
      sendJson(res, 200, { title, by: byline, results: await viaEdit(() => searchAudioSources(kind, title, byline)) });
    });

    router.add('POST', `/api/${table}/:id/match`, async (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      const id = target(user, params.id);
      const body = await readJson(req);
      if (typeof body.source !== 'string' || typeof body.id !== 'string' || body.id.length > 64) throw new HttpError(400, 'Choose a result from the list.');
      await viaEdit(() => applyMatch(db, libraries.audio, kind, id, body.source as never, body.id as string));
      logEvent(db, 'metadata_edited', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `${kind} ${id}: matched to ${body.source} ${body.id}` });
      sendJson(res, 200, editorView(id));
    });

    router.add('PUT', `/api/${table}/:id/cover`, async (req, res, params) => {
      const { user } = ctx.requireAdmin(req);
      const id = target(user, params.id);
      const body = await readJson(req, Math.ceil(MAX_UPLOAD * 1.4) + 4096);
      if (typeof body.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data)) throw new HttpError(400, 'Send the image as base64.');
      if (!libraries.audio.ffmpegPath) throw new HttpError(503, 'Covers need ffmpeg.');
      const name = await viaEdit(() => storeCover(libraries.audio.ffmpegPath!, libraries.audio.artDir, kind, id, Buffer.from(body.data as string, 'base64')));
      saveAudioEdits(db, kind, id, { cover: name });
      sendJson(res, 200, editorView(id));
    });
  }

  // A search result's cover or an artwork choice, fetched by Kino: the page itself only loads images from Kino.
  router.add('GET', '/api/image-preview', async (req, res) => {
    ctx.requireAdmin(req);
    const url = new URL(req.url ?? '/', 'http://kino').searchParams.get('url') ?? '';
    if (url.length > 500) throw new HttpError(404, 'Not found.');
    const bytes = await fetchPreview(url).catch(() => null);
    const extension = bytes && imageExtension(bytes);
    if (!bytes || !extension) throw new HttpError(404, 'Not found.');
    res.writeHead(200, {
      'Content-Type': extension === '.jpg' ? 'image/jpeg' : extension === '.png' ? 'image/png' : 'image/webp',
      'Content-Length': bytes.length,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(bytes);
  });
}
