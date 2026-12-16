/**
 * Routes for browsing and watching: libraries, home rows, search, item
 * details, progress, playback decisions, direct streams, HLS conversion,
 * subtitles, and artwork. Every route requires a signed-in user.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  allTitles, newEpisodes, setShowTracks, showTracks, becauseYouWatched, byGenre, favorites, featured, canSeePerson, collectionFor, getCollection, listCollections, continueWatching, getPerson, personPhoto, episodes, genreCounts, getItem, itemExtras, libraryItems, myList, nextEpisode, playableFile, recentlyAdded, saveProgress, search,
  setInList, setWatched, similar,
} from '../catalog.ts';
import { canAccess, canSeeLibrary } from '../access.ts';
import type { User } from '../auth.ts';
import type { Db } from '../db.ts';
import type { Context } from '../context.ts';
import { HttpError, readJson, sendFile, sendJson } from '../http.ts';
import { cleanCapabilities, decidePlayback, defaultAudioOrder, type Quality } from '../playback.ts';
import type { MediaInfo } from '../probe.ts';
import { keyframeSegments } from '../transcode.ts';
import { Semaphore } from '../security.ts';
import { addSubtitles, listSubtitles, MAX_SUBTITLE_BYTES, pruneAddedSubtitles, readAsVtt, removeSubtitles, subtitlePath } from '../subtitles.ts';
import { audioTrackName, subtitleTrackName } from '../tracks.ts';
import { trailerFile, trailersOf } from '../trailers.ts';
import { discoverRows } from '../discover.ts';
import { recommend, seasonal, viewingHistory } from '../recommend.ts';
import { OpenSubtitlesError, type SubtitleTarget } from '../opensubtitles.ts';
import { describeClient, playerId, streamId } from '../viewers.ts';

const QUALITIES: Quality[] = ['auto', 'original', '1080p', '720p', '480p'];
// How long a first play waits for a file's key frames before re-encoding instead of copying.
const COPY_WAIT_MS = 8000;
const extracting = new Semaphore(2, 20);

/** Kino's version, for the User-Agent OpenSubtitles asks for; part of the code, not read from disk at run time. */
/** Home's personal rows: recommendations from what this viewer watches, and one for the time of year. */
function picks(db: Db, user: User) {
  const titles = allTitles(db, user);
  return { recommended: recommend(titles, titles, viewingHistory(db, user)), seasonal: seasonal(titles) };
}

export function mediaRoutes(ctx: Context): void {
  const { router, db, libraries, transcoder, config } = ctx;
  const subtitleCache = path.join(config.dataDir, 'subtitle-cache');
  /** Subtitles added from the player or downloaded: media folders are often mounted read-only. */
  const addedSubtitles = path.join(config.dataDir, 'subtitles');
  void pruneAddedSubtitles(db, addedSubtitles).catch(() => {});
  const openSubtitles = ctx.openSubtitles;
  /** Hidden and missing titles look the same to a restricted user: not found. */
  const requireAccess = (user: User, itemId: number) => {
    if (!canAccess(db, user, itemId)) throw new HttpError(404, 'Not found.');
  };

  router.add('GET', '/api/libraries', (req, res) => {
    const { user } = ctx.requireUser(req);
    const list = libraries.list();
    // Folder paths and scan details are for admins; everyone else needs names only.
    sendJson(res, 200, user.isAdmin ? list : list.filter(library => canSeeLibrary(user, library.id)).map(({ id, name, kind, itemCount, scanning }) => ({ id, name, kind, itemCount, scanning })));
  });

  router.add('GET', '/api/libraries/:id/items', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    if (!canSeeLibrary(user, id)) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, libraryItems(db, user, id));
  });

  router.add('GET', '/api/libraries/:id/discover', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const library = libraries.get(id);
    if (!library || !canSeeLibrary(user, id)) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, discoverRows(db, user, id, library.kind === 'shows' ? 'show' : 'movie', ctx.charts));
  });

  router.add('GET', '/api/home', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, {
      featured: featured(db, user),
      continueWatching: continueWatching(db, user),
      newEpisodes: newEpisodes(db, user),
      because: becauseYouWatched(db, user),
      myList: myList(db, user, 30),
      favorites: favorites(db, user, 30),
      recentMovies: recentlyAdded(db, user, 'movie'),
      recentShows: recentlyAdded(db, user, 'show'),
      genres: genreCounts(db, user).slice(0, 16),
      ...picks(db, user),
    });
  });

  router.add('GET', '/api/mylist', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, myList(db, user, 500));
  });

  router.add('GET', '/api/genres', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, genreCounts(db, user));
  });

  router.add('GET', '/api/browse', (req, res) => {
    const { user } = ctx.requireUser(req);
    const genre = new URL(req.url ?? '/', 'http://local').searchParams.get('genre')?.trim() ?? '';
    if (!genre || genre.length > 60) throw new HttpError(400, 'Choose a genre.');
    sendJson(res, 200, byGenre(db, user, genre));
  });

  router.add('PUT', '/api/items/:id/list', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const body = await readJson(req);
    const item = getItem(db, user, id);
    if (!item || item.kind === 'episode') throw new HttpError(404, 'Not found.');
    setInList(db, user.id, id, body.inList === true);
    sendJson(res, 200, { inList: body.inList === true });
  });

  router.add('GET', '/api/items/:id/match', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = getItem(db, user, ctx.idParam(params.id));
    if (!item || item.kind === 'episode') throw new HttpError(404, 'Not found.');
    const url = new URL(req.url ?? '/', 'http://local');
    const query = (url.searchParams.get('q') ?? item.title).trim().slice(0, 100);
    const year = Number(url.searchParams.get('year')) || null;
    try {
      sendJson(res, 200, await ctx.metadata.candidates(item.kind, query, year && year > 1800 && year < 2200 ? year : null));
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
  });

  router.add('POST', '/api/items/:id/match', async (req, res, params) => {
    ctx.requireAdmin(req);
    const id = ctx.idParam(params.id);
    const body = await readJson(req);
    // `tmdbId` is the older form of this request, from before there were other sources.
    const source = typeof body.source === 'string' ? body.source : body.tmdbId !== undefined ? 'tmdb' : '';
    const sourceId = typeof body.id === 'string' ? body.id : body.tmdbId !== undefined ? String(body.tmdbId) : '';
    if (!source || !/^[\w-]{1,20}$/.test(sourceId)) throw new HttpError(400, 'Choose a result.');
    try {
      await ctx.metadata.setMatch(id, source, sourceId);
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/search', (req, res) => {
    const { user } = ctx.requireUser(req);
    const query = new URL(req.url ?? '/', 'http://local').searchParams.get('q')?.trim() ?? '';
    sendJson(res, 200, query ? search(db, user, query.slice(0, 100)) : []);
  });

  router.add('GET', '/api/collections', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, listCollections(db, user));
  });

  router.add('GET', '/api/collections/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const collection = getCollection(db, user, ctx.idParam(params.id));
    if (!collection) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, collection);
  });

  /** Remembers the audio or subtitle language picked while watching a show, for its other episodes. */
  router.add('PUT', '/api/items/:id/tracks', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const item = getItem(db, user, ctx.idParam(params.id));
    if (!item) throw new HttpError(404, 'Not found.');
    const showId = item.kind === 'show' ? item.id : item.showId;
    if (!showId) throw new HttpError(400, 'Only shows remember audio and subtitles.');
    const body = await readJson(req);
    const language = (value: unknown, allowOff: boolean) => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string' || !(/^[a-z]{2,3}(-[A-Z]{2})?$/.test(value) || (allowOff && value === ''))) throw new HttpError(400, 'Give a language code such as en or ja.');
      return value;
    };
    const choice = { audioLanguage: language(body.audioLanguage, false), subtitleLanguage: language(body.subtitleLanguage, true) };
    setShowTracks(db, user.id, showId, choice);
    sendJson(res, 200, showTracks(db, user.id, showId));
  });

  router.add('GET', '/api/items/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const item = getItem(db, user, ctx.idParam(params.id));
    if (!item) throw new HttpError(404, 'Not found.');
    const file = item.kind === 'show' ? null : playableFile(db, item.id);
    const info = file?.info ?? null;
    // Someone looking at a title may well play it: have its seek previews ready by then.
    if (file) ctx.trickplay.status(file);
    sendJson(res, 200, {
      item,
      ...itemExtras(db, item.showId ?? item.id),
      episodes: item.kind === 'show' ? episodes(db, user, item.id) : undefined,
      similar: item.kind === 'episode' ? undefined : similar(db, user, item.id),
      collection: item.kind === 'movie' ? collectionFor(db, user, item.id) : undefined,
      next: item.kind === 'episode' ? nextEpisode(db, user, item.id) : undefined,
      showTracks: item.kind === 'episode' && item.showId ? showTracks(db, user.id, item.showId) : undefined,
      markers: item.kind === 'episode' ? ctx.markers.markers(item.id) : undefined,
      trailers: item.kind === 'episode' ? undefined : trailersOf(db, item.id),
      subtitles: item.kind === 'show' ? undefined : [
        ...listSubtitles(db, item.id),
        ...(info?.subtitles ?? []).filter(stream => stream.text).map(stream => ({
          id: `e${stream.order}`,
          ...subtitleTrackName(stream),
          forced: stream.forced,
          url: `/api/items/${item.id}/embedded-subtitles/${stream.order}.vtt`,
          removable: false,
        })),
      ],
      audioTracks: info?.audio.map(stream => ({
        order: stream.order,
        ...audioTrackName(stream),
        isDefault: stream.order === defaultAudioOrder(info),
      })),
      media: info?.video ? { width: info.video.width, height: info.video.height, codec: info.video.codec, hdr: info.video.hdr, bitDepth: info.video.bitDepth } : null,
    });
  });

  // What the file is: container, streams, size. Folder paths are for admins, like library paths.
  router.add('GET', '/api/items/:id/media-info', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    requireAccess(user, id);
    const row = db.prepare(
      `SELECT i.kind, i.path, i.size, i.mtime, i.added_at, i.metadata_source, i.metadata_id, i.media_info, l.name AS library
       FROM items i JOIN libraries l ON l.id = i.library_id WHERE i.id = ?`,
    ).get(id) as { kind: string; path: string | null; size: number | null; mtime: number | null; added_at: number; metadata_source: string | null; metadata_id: string | null; media_info: string | null; library: string } | undefined;
    if (!row || !row.path) throw new HttpError(404, 'This title has no file of its own.');
    let info: MediaInfo | null = null;
    try {
      info = row.media_info ? (JSON.parse(row.media_info) as MediaInfo) : null;
    } catch {
      info = null;
    }
    const sidecars = db.prepare('SELECT id, path, label FROM subtitles WHERE item_id = ? ORDER BY label').all(id) as { id: number; path: string; label: string }[];
    sendJson(res, 200, {
      library: row.library,
      fileName: path.basename(row.path),
      path: user.isAdmin ? row.path : null,
      size: row.size,
      modifiedAt: row.mtime,
      addedAt: row.added_at,
      metadata: row.metadata_source ? { source: row.metadata_source, id: row.metadata_id } : null,
      probed: !!info,
      container: info?.container ?? null,
      duration: info?.duration ?? null,
      bitrate: info?.bitrate ?? null,
      video: info?.video ? { codec: info.video.codec, profile: info.video.profile, width: info.video.width, height: info.video.height, bitDepth: info.video.bitDepth, hdr: info.video.hdr, pixelFormat: info.video.pixelFormat } : null,
      audio: (info?.audio ?? []).map(stream => ({ ...audioTrackName(stream), codec: stream.codec, channels: stream.channels, isDefault: stream.isDefault })),
      subtitles: [
        ...(info?.subtitles ?? []).map(stream => ({ label: subtitleTrackName(stream).label, codec: stream.codec, kind: 'embedded' as const, playable: stream.text, path: null })),
        ...sidecars.map(subtitle => ({ label: subtitle.label, codec: path.extname(subtitle.path).slice(1).toLowerCase(), kind: 'file' as const, playable: true, path: user.isAdmin ? subtitle.path : null })),
      ],
    });
  });

  router.add('PUT', '/api/items/:id/progress', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const body = await readJson(req);
    const position = Number(body.position);
    const duration = body.duration === null || body.duration === undefined ? null : Number(body.duration);
    if (!Number.isFinite(position) || position < 0 || position > 1e6 || (duration !== null && (!Number.isFinite(duration) || duration <= 0 || duration > 1e6))) {
      throw new HttpError(400, 'Invalid position.');
    }
    if (!playableFile(db, id)) throw new HttpError(404, 'Not found.');
    requireAccess(user, id);
    saveProgress(db, user.id, id, position, duration);
    ctx.family.record(user.id, id, body.paused !== true);
    // Out of screen time (or into bedtime): the player stops and says why.
    const timeUp = ctx.family.screenTime(user.id).message;
    // Players since 0.9.1 send an id, so the dashboard can tell them apart and send them a stop or a message.
    const player = playerId(body.player);
    const key = player ?? `legacy-${user.id}-${id}`;
    // At the very end the viewing is over; while the credits play it still counts.
    if (duration && position >= duration - 2) {
      ctx.viewers.leave(key);
      sendJson(res, 200, { ok: true, command: null, timeUp });
      return;
    }
    const command = ctx.viewers.report({
      player: key,
      userId: user.id,
      username: user.username,
      itemId: id,
      position,
      duration,
      paused: body.paused === true,
      client: describeClient(req.headers['user-agent']),
      address: ctx.ip(req),
      stream: streamId(body.stream),
    });
    sendJson(res, 200, { ok: true, command: player ? command : null, timeUp });
  });

  router.add('PUT', '/api/items/:id/watched', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    const id = ctx.idParam(params.id);
    if (!getItem(db, user, id)) throw new HttpError(404, 'Not found.');
    setWatched(db, user.id, id, body.watched === true);
    sendJson(res, 200, { ok: true });
  });

  // ---- Playback ---------------------------------------------------------------

  router.add('POST', '/api/items/:id/playback', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const file = playableFile(db, ctx.idParam(params.id));
    if (!file) throw new HttpError(404, 'Not found.');
    requireAccess(user, file.id);
    const body = await readJson(req);
    const quality = QUALITIES.includes(body.quality as Quality) ? (body.quality as Quality) : 'auto';
    const audio = Number.isInteger(body.audio) && (body.audio as number) >= 0 ? (body.audio as number) : null;
    const screenTime = ctx.family.screenTime(user.id);
    if (screenTime.blocked) throw new HttpError(403, screenTime.message!);
    const decision = decidePlayback(file.path, file.info, { capabilities: cleanCapabilities(body.capabilities), quality, audio });
    // And the next episode's, while this one plays.
    const following = nextEpisode(db, user, file.id);
    const followingFile = following ? playableFile(db, following.id) : null;
    if (followingFile) ctx.trickplay.status(followingFile);
    if (decision.mode === 'direct' || !file.info) {
      sendJson(res, 200, { mode: 'direct', url: `/api/items/${file.id}/stream`, reasons: [], audio: decision.audioOrder });
      return;
    }
    // Copying the video needs its key frames. The first play of a file reads them
    // (seconds, at disk speed); if that takes too long this time, the video is
    // re-encoded instead and the next play copies.
    const keyframes = decision.copyVideo && file.info.duration ? await ctx.keyframes.lookup(file, COPY_WAIT_MS) : null;
    const copyStarts = keyframes ? keyframeSegments(keyframes, file.info.duration!) : null;
    const session = await transcoder.start({
      userId: user.id,
      username: user.username,
      itemId: file.id,
      title: file.title,
      file: file.path,
      info: file.info,
      audioOrder: decision.audioOrder,
      target: decision.target!,
      reasons: decision.reasons,
      copyStarts,
    });
    sendJson(res, 200, { mode: 'hls', url: session.playlist, sessionId: session.sessionId, reasons: decision.reasons, audio: decision.audioOrder, height: decision.target!.height, videoCopied: !!copyStarts });
  });

  router.add('GET', '/api/transcode/:session/:file', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    if (params.file === 'main.m3u8') {
      const body = transcoder.playlist(params.session ?? '', user.id);
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    const segment = await transcoder.segment(params.session ?? '', user.id, params.file ?? '');
    await sendFile(req, res, segment, 'private, no-store');
  });

  router.add('DELETE', '/api/transcode/:session', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    transcoder.stop(params.session ?? '', user.id);
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/items/:id/trickplay', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const file = playableFile(db, ctx.idParam(params.id));
    if (!file) throw new HttpError(404, 'Not found.');
    requireAccess(user, file.id);
    const status = ctx.trickplay.status(file);
    sendJson(res, 'manifest' in status ? 200 : status.pending ? 202 : 404, status);
  });

  router.add('GET', '/api/items/:id/trickplay/:sheet', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const file = playableFile(db, ctx.idParam(params.id));
    const match = /^(\d{1,4})\.jpg$/.exec(params.sheet ?? '');
    if (!file || !match) throw new HttpError(404, 'Not found.');
    requireAccess(user, file.id);
    const sheet = ctx.trickplay.sheet(file, Number(match[1]));
    if (!sheet) throw new HttpError(404, 'Not found.');
    await sendFile(req, res, sheet, 'private, max-age=604800');
  });

  router.add('GET', '/api/items/:id/stream', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const file = playableFile(db, ctx.idParam(params.id));
    if (!file) throw new HttpError(404, 'Not found.');
    requireAccess(user, file.id);
    await sendFile(req, res, file.path, 'private, no-store');
  });

  router.add('GET', '/api/trailers/:id', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const trailer = trailerFile(db, ctx.idParam(params.id));
    // The trailer is shown to whoever may see its title, and to nobody else.
    if (!trailer || !canAccess(db, user, trailer.itemId)) throw new HttpError(404, 'Not found.');
    await sendFile(req, res, trailer.path, 'private, no-store');
  });

  // ---- Subtitles and artwork --------------------------------------------------

  /** A movie or episode an admin may give subtitles to. */
  const subtitleTarget = (user: User, value: string | undefined): number => {
    const itemId = ctx.idParam(value);
    requireAccess(user, itemId);
    const row = db.prepare('SELECT kind FROM items WHERE id = ?').get(itemId) as { kind: string } | undefined;
    if (row?.kind !== 'movie' && row?.kind !== 'episode') throw new HttpError(400, 'Subtitles belong to a movie or an episode.');
    return itemId;
  };

  // Everyone who may watch the title sees what is added, so adding and removing are for admins.
  router.add('POST', '/api/items/:id/subtitles', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const itemId = subtitleTarget(user, params.id);
    // Base64 keeps the file's own bytes, so a Windows-1252 SRT is decoded on the server like a sidecar.
    const body = await readJson(req, Math.ceil(MAX_SUBTITLE_BYTES * 1.4) + 4096);
    if (typeof body.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.data)) throw new HttpError(400, 'Send the file as base64.');
    const fileName = typeof body.fileName === 'string' ? body.fileName.slice(0, 200) : 'subtitles.srt';
    try {
      const id = await addSubtitles(db, addedSubtitles, itemId, {
        bytes: Buffer.from(body.data, 'base64'),
        fileName,
        language: typeof body.language === 'string' ? body.language : null,
        source: 'added',
        userId: user.id,
      });
      sendJson(res, 201, { id, subtitles: listSubtitles(db, itemId) });
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
  });

  /** OpenSubtitles' errors carry a status and a message meant for the admin. */
  const viaOpenSubtitles = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof OpenSubtitlesError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };

  router.add('GET', '/api/opensubtitles', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, openSubtitles.status());
  });

  // The account is the admin's own OpenSubtitles one; it raises the daily download limit.
  router.add('PUT', '/api/opensubtitles/account', async (req, res) => {
    ctx.requireAdmin(req);
    const body = await readJson(req);
    const username = typeof body.username === 'string' ? body.username.trim().slice(0, 100) : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
    await viaOpenSubtitles(() => openSubtitles.setAccount(username && password ? { username, password } : null));
    sendJson(res, 200, openSubtitles.status());
  });

  const searchTarget = (itemId: number): SubtitleTarget => {
    const row = db.prepare(
      `SELECT i.kind, i.title, i.year, i.tmdb_id, i.season, i.episode, i.path, s.title AS show_title, s.year AS show_year, s.tmdb_id AS show_tmdb
       FROM items i LEFT JOIN items s ON s.id = i.parent_id WHERE i.id = ?`,
    ).get(itemId) as { kind: 'movie' | 'episode'; title: string; year: number | null; tmdb_id: number | null; season: number | null; episode: number | null; path: string | null; show_title: string | null; show_year: number | null; show_tmdb: number | null };
    return row.kind === 'episode'
      ? { kind: 'episode', title: row.show_title ?? row.title, year: row.show_year, tmdbId: row.show_tmdb, season: row.season, episode: row.episode, file: row.path }
      : { kind: 'movie', title: row.title, year: row.year, tmdbId: row.tmdb_id, season: null, episode: null, file: row.path };
  };

  router.add('GET', '/api/items/:id/subtitles/search', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const itemId = subtitleTarget(user, params.id);
    const language = new URL(req.url ?? '/', 'http://local').searchParams.get('language') ?? '';
    if (!/^[a-z]{2,3}(-[a-z]{2})?$/i.test(language)) throw new HttpError(400, 'Choose a language.');
    sendJson(res, 200, await viaOpenSubtitles(() => openSubtitles.search(searchTarget(itemId), language)));
  });

  router.add('POST', '/api/items/:id/subtitles/download', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const itemId = subtitleTarget(user, params.id);
    const body = await readJson(req);
    if (!Number.isSafeInteger(body.fileId) || (body.fileId as number) <= 0) throw new HttpError(400, 'Choose subtitles to download.');
    const file = await viaOpenSubtitles(() => openSubtitles.download(body.fileId as number));
    try {
      const id = await addSubtitles(db, addedSubtitles, itemId, {
        bytes: file.bytes,
        fileName: file.fileName,
        language: typeof body.language === 'string' ? body.language : null,
        source: 'opensubtitles',
        userId: user.id,
      });
      sendJson(res, 201, { id, subtitles: listSubtitles(db, itemId), remaining: file.remaining });
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
  });

  router.add('DELETE', '/api/subtitles/:id', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const id = ctx.idParam(params.id);
    const existing = subtitlePath(db, id);
    if (existing) requireAccess(user, existing.itemId);
    const removed = await removeSubtitles(db, id);
    if (!removed) throw new HttpError(404, 'Only subtitles added in Kino can be removed here.');
    sendJson(res, 200, { subtitles: listSubtitles(db, removed.itemId) });
  });

  router.add('GET', '/api/subtitles/:file', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const match = /^(\d{1,12})\.vtt$/.exec(params.file ?? '');
    const subtitle = match ? subtitlePath(db, Number(match[1])) : null;
    if (!subtitle) throw new HttpError(404, 'Not found.');
    requireAccess(user, subtitle.itemId);
    const file = subtitle.path;
    let text: string;
    try {
      text = await readAsVtt(file);
    } catch {
      throw new HttpError(404, 'Subtitle file is missing. Rescan the library.');
    }
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, max-age=300' });
    res.end(req.method === 'HEAD' ? undefined : text);
  });

  router.add('GET', '/api/items/:id/embedded-subtitles/:file', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const file = playableFile(db, ctx.idParam(params.id));
    const match = /^(\d{1,3})\.vtt$/.exec(params.file ?? '');
    const stream = match && file?.info?.subtitles.find(candidate => candidate.order === Number(match[1]) && candidate.text);
    if (!file || !stream) throw new HttpError(404, 'Not found.');
    requireAccess(user, file.id);
    fs.mkdirSync(subtitleCache, { recursive: true });
    const cached = path.join(subtitleCache, `${file.id}-${stream.order}-${file.mtime ?? 0}.vtt`);
    if (!fs.existsSync(cached)) {
      const temporary = `${cached}.${process.pid}.tmp`;
      const ok = await extracting
        .run(() => new Promise<boolean>(resolve => {
          execFile(
            config.ffmpegPath,
            ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', file.path, '-map', `0:s:${stream.order}`, '-f', 'webvtt', '-y', temporary],
            { timeout: 120_000, windowsHide: true },
            error => resolve(!error),
          );
        }))
        .catch(() => false);
      if (!ok || !fs.existsSync(temporary)) {
        fs.rmSync(temporary, { force: true });
        throw new HttpError(500, "These subtitles couldn't be read from the file.");
      }
      fs.renameSync(temporary, cached);
    }
    await sendFile(req, res, cached, 'private, max-age=3600');
  });

  router.add('GET', '/api/people/:id', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    // Hidden and missing people look the same to a restricted user.
    if (!canSeePerson(db, user, id)) throw new HttpError(404, 'Not found.');
    await ctx.metadata.refreshPerson(id);
    const person = getPerson(db, user, id);
    if (!person) throw new HttpError(404, 'Not found.');
    sendJson(res, 200, person);
  });

  router.add('GET', '/api/people/:id/photo', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const id = ctx.idParam(params.id);
    const photo = canSeePerson(db, user, id) ? personPhoto(db, id) : null;
    if (!photo || !/^person-\d{1,12}(\.[0-9a-f]{12})?\.(jpg|png|webp)$/.test(photo)) throw new HttpError(404, 'Not found.');
    await sendFile(req, res, path.join(ctx.metadata.imagesPath, photo), imageCaching(photo));
  });

  router.add('GET', '/api/images/:name', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const name = /^(\d{1,12})-[\w-]{1,60}(\.[0-9a-f]{12})?\.(jpg|jpeg|png|webp)$/i.exec(params.name ?? '');
    if (!name) throw new HttpError(404, 'Not found.');
    // Artwork is named after its item, so it is as private as the item.
    requireAccess(user, Number(name[1]));
    await sendFile(req, res, path.join(ctx.metadata.imagesPath, params.name!), imageCaching(params.name!));
  });
}

/** Images named with a hash of their contents never change, so browsers may keep them; older names are rechecked daily. */
function imageCaching(name: string): string {
  return /\.[0-9a-f]{12}\.\w+$/.test(name) ? 'private, max-age=31536000, immutable' : 'private, max-age=86400';
}
