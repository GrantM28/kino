/**
 * Admin-only routes: user accounts, libraries, the security log, and server
 * activity. The last admin can never be deleted or demoted, so the server
 * cannot be left without anyone able to manage it.
 */
import {
  adminCount, createUser, deleteUser, getUser, listUsers, passwordProblem, revokeSessions, saveTwoFactor, setAdmin, setPassword, setFamily, setRestrictions, usernameProblem,
} from '../auth.ts';
import { RATING_LIMITS } from '../access.ts';
import { VERSION } from '../version.ts';
import { SettingError } from '../settings.ts';
import type { Context } from '../context.ts';
import { BEDTIME } from '../family.ts';
import { HttpError, readJson, sendJson } from '../http.ts';
import { listEvents, logEvent } from '../security.ts';
import type { LibraryKind } from '../scanner.ts';

export function adminRoutes(ctx: Context): void {
  const { router, db, libraries } = ctx;

  router.add('GET', '/api/users', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, listUsers(db));
  });

  router.add('POST', '/api/users', async (req, res) => {
    const { user: admin } = ctx.requireAdmin(req);
    const body = await readJson(req);
    const problem = usernameProblem(body.username) ?? passwordProblem(body.password, body.username as string);
    if (problem) throw new HttpError(400, problem);
    let created;
    try {
      created = await createUser(db, body.username as string, body.password as string, body.isAdmin === true);
    } catch {
      throw new HttpError(409, 'That username is taken.');
    }
    logEvent(db, 'user_created', { userId: admin.id, username: admin.username, ip: ctx.ip(req), detail: `${created.username}${created.isAdmin ? ' (admin)' : ''}` });
    sendJson(res, 201, created);
  });

  router.add('PATCH', '/api/users/:id', async (req, res, params) => {
    const { user: admin } = ctx.requireAdmin(req);
    const target = getUser(db, ctx.idParam(params.id));
    if (!target) throw new HttpError(404, 'User not found.');
    const body = await readJson(req);
    const ip = ctx.ip(req);
    if (typeof body.isAdmin === 'boolean' && body.isAdmin !== target.isAdmin) {
      if (!body.isAdmin && target.isAdmin && adminCount(db) <= 1) throw new HttpError(400, 'Kino needs at least one admin.');
      setAdmin(db, target.id, body.isAdmin);
      // A role change takes effect everywhere at once.
      revokeSessions(db, target.id);
      logEvent(db, 'user_role_changed', { userId: admin.id, username: admin.username, ip, detail: `${target.username} → ${body.isAdmin ? 'admin' : 'user'}` });
    }
    if (body.password !== undefined) {
      const problem = passwordProblem(body.password, target.username);
      if (problem) throw new HttpError(400, problem);
      await setPassword(db, target.id, body.password as string, null);
      logEvent(db, 'password_reset', { userId: admin.id, username: admin.username, ip, detail: target.username });
    }
    if (body.maxRating !== undefined || body.libraries !== undefined) {
      const current = getUser(db, target.id)!;
      let maxRating = current.maxRating;
      let allowed = current.libraries;
      if (body.maxRating !== undefined) {
        if (body.maxRating !== null && !(RATING_LIMITS as readonly unknown[]).includes(body.maxRating)) throw new HttpError(400, 'Choose a rating limit from the list.');
        maxRating = body.maxRating as string | null;
      }
      if (body.libraries !== undefined) {
        if (body.libraries === null) allowed = null;
        else if (Array.isArray(body.libraries) && body.libraries.every(id => Number.isSafeInteger(id) && libraries.get(id as number))) allowed = [...new Set(body.libraries as number[])];
        else throw new HttpError(400, 'Choose libraries from the list.');
      }
      setRestrictions(db, target.id, maxRating, allowed);
      logEvent(db, 'user_access_changed', {
        userId: admin.id, username: admin.username, ip,
        detail: `${target.username}: ${maxRating ? `up to ${maxRating}` : 'any rating'}, ${allowed ? `${allowed.length} libraries` : 'all libraries'}`,
      });
    }
    if (body.kids !== undefined || body.dailyMinutes !== undefined || body.bedtime !== undefined) {
      const current = getUser(db, target.id)!;
      if (current.isAdmin) throw new HttpError(400, "Admins can't have kids mode or screen time.");
      const family = { kids: current.kids, dailyMinutes: current.dailyMinutes, bedtime: current.bedtime };
      if (body.kids !== undefined) family.kids = body.kids === true;
      if (body.dailyMinutes !== undefined) {
        if (body.dailyMinutes !== null && (!Number.isInteger(body.dailyMinutes) || (body.dailyMinutes as number) < 5 || (body.dailyMinutes as number) > 1440)) throw new HttpError(400, 'A daily limit is 5 minutes to 24 hours.');
        family.dailyMinutes = body.dailyMinutes as number | null;
      }
      if (body.bedtime !== undefined) {
        if (body.bedtime !== null && (typeof body.bedtime !== 'string' || !BEDTIME.test(body.bedtime))) throw new HttpError(400, 'A bedtime is two times, like 20:30-07:00.');
        family.bedtime = body.bedtime as string | null;
      }
      setFamily(db, target.id, family);
      logEvent(db, 'user_access_changed', {
        userId: admin.id, username: admin.username, ip,
        detail: `${target.username}: ${family.kids ? 'kids mode' : 'no kids mode'}, ${family.dailyMinutes ? `${family.dailyMinutes} min a day` : 'no daily limit'}, ${family.bedtime ? `bedtime ${family.bedtime}` : 'no bedtime'}`,
      });
    }
    if (body.resetTwoFactor === true) {
      saveTwoFactor(db, target.id, null);
      logEvent(db, 'two_factor_disabled', { userId: admin.id, username: admin.username, ip, detail: `reset for ${target.username}` });
    }
    sendJson(res, 200, getUser(db, target.id));
  });

  router.add('DELETE', '/api/users/:id', (req, res, params) => {
    const { user: admin } = ctx.requireAdmin(req);
    const id = ctx.idParam(params.id);
    if (id === admin.id) throw new HttpError(400, "You can't delete your own account.");
    const target = getUser(db, id);
    if (!target) throw new HttpError(404, 'User not found.');
    if (target.isAdmin && adminCount(db) <= 1) throw new HttpError(400, 'Kino needs at least one admin.');
    deleteUser(db, id);
    logEvent(db, 'user_deleted', { userId: admin.id, username: admin.username, ip: ctx.ip(req), detail: target.username });
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/users/:id/revoke-sessions', (req, res, params) => {
    const { user: admin } = ctx.requireAdmin(req);
    const target = getUser(db, ctx.idParam(params.id));
    if (!target) throw new HttpError(404, 'User not found.');
    const count = revokeSessions(db, target.id);
    logEvent(db, 'sessions_revoked', { userId: admin.id, username: admin.username, ip: ctx.ip(req), detail: `${count} for ${target.username}` });
    sendJson(res, 200, { revoked: count });
  });

  router.add('GET', '/api/admin/events', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, listEvents(db));
  });

  router.add('GET', '/api/admin/activity', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, { transcoding: ctx.transcoder.activity(), encoder: ctx.transcoder.describe(), libraryRoots: ctx.config.libraryRoots, metadataSources: ctx.metadata.sources() });
  });

  // Stop someone's playback, or show them a message. The player gets it with its next report, within 10 seconds;
  // a stop also ends a converted stream on the server at once.
  router.add('POST', '/api/admin/playing/:player', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const body = await readJson(req);
    const action = body.action;
    if (action !== 'stop' && action !== 'message') throw new HttpError(400, 'Unknown action.');
    const text = typeof body.text === 'string' ? body.text : '';
    if (action === 'message' && !text.trim()) throw new HttpError(400, 'Write a message first.');
    const player = params.player ?? '';
    const viewer = ctx.viewers.get(player);
    if (!viewer || !ctx.viewers.send(player, { kind: action, text, from: user.username })) throw new HttpError(404, 'That player has closed.');
    if (action === 'stop' && viewer.stream) ctx.transcoder.stop(viewer.stream, viewer.userId);
    logEvent(db, action === 'stop' ? 'playback_stopped' : 'playback_messaged', { userId: user.id, detail: `${viewer.username}, item ${viewer.itemId}` });
    sendJson(res, 200, { ok: true });
  });

  // Everything the dashboard shows in one request, polled every few seconds while it is open.
  router.add('GET', '/api/admin/dashboard', (req, res) => {
    ctx.requireAdmin(req);
    const now = Date.now();
    const converting = ctx.transcoder.activity();
    // Each open player reports every 10 seconds, so the list is who is watching now.
    const titleOf = db.prepare(
      `SELECT i.kind, i.title, i.season, i.episode, s.title AS show_title FROM items i LEFT JOIN items s ON s.id = i.parent_id WHERE i.id = ?`,
    );
    const playing = ctx.viewers.active(now).slice(0, 50).flatMap(viewer => {
      const row = titleOf.get(viewer.itemId) as { kind: string; title: string; season: number | null; episode: number | null; show_title: string | null } | undefined;
      if (!row) return [];
      const session = converting.find(one => one.itemId === viewer.itemId && one.username === viewer.username);
      return [{
        // Players from before 0.9.1 have no id of their own and can't take commands.
        player: viewer.player.startsWith('legacy-') ? null : viewer.player,
        username: viewer.username,
        itemId: viewer.itemId,
        title: row.kind === 'episode' && row.show_title ? `${row.show_title} · S${String(row.season ?? 0).padStart(2, '0')}E${String(row.episode ?? 0).padStart(2, '0')} · ${row.title}` : row.title,
        position: viewer.position,
        duration: viewer.duration,
        paused: viewer.paused,
        client: viewer.client,
        address: viewer.address,
        startedAt: viewer.startedAt,
        stopping: ctx.viewers.stopping(viewer.player),
        method: session ? (session.quality.startsWith('Original') ? 'remux' : 'convert') : 'direct',
        quality: session?.quality ?? null,
        reasons: session?.reasons ?? [],
      }];
    });
    const libraryStats = (db.prepare(
      `SELECT l.id, l.name, l.kind, l.last_scan_at,
         CASE l.kind WHEN 'music' THEN (SELECT COUNT(*) FROM albums a WHERE a.library_id = l.id)
           WHEN 'audiobooks' THEN (SELECT COUNT(*) FROM books b WHERE b.library_id = l.id)
           ELSE (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show')) END AS titles,
         CASE l.kind WHEN 'music' THEN (SELECT COUNT(*) FROM tracks t WHERE t.library_id = l.id)
           ELSE (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind = 'episode') END AS episodes,
         (SELECT COALESCE(SUM(size), 0) FROM items i WHERE i.library_id = l.id AND i.kind != 'show')
           + (SELECT COALESCE(SUM(size), 0) FROM tracks t WHERE t.library_id = l.id)
           + (SELECT COALESCE(SUM(f.size), 0) FROM book_files f JOIN books b ON b.id = f.book_id WHERE b.library_id = l.id) AS bytes,
         (SELECT COALESCE(SUM(duration), 0) FROM items i WHERE i.library_id = l.id AND i.kind != 'show')
           + (SELECT COALESCE(SUM(duration), 0) FROM tracks t WHERE t.library_id = l.id)
           + (SELECT COALESCE(SUM(duration), 0) FROM books b WHERE b.library_id = l.id) AS seconds,
         (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show') AND i.metadata_checked_at IS NULL) AS waiting,
         (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show') AND i.metadata_checked_at IS NOT NULL AND i.metadata_source IS NULL) AS unmatched,
         (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.kind IN ('movie', 'show') AND i.poster IS NULL) AS no_poster
       FROM libraries l ORDER BY l.name`,
    ).all() as { id: number; name: string; kind: string; last_scan_at: number | null; titles: number; episodes: number; bytes: number; seconds: number; waiting: number; unmatched: number; no_poster: number }[]);
    const views = new Map(libraries.list().map(view => [view.id, view]));
    const users = db.prepare(
      `SELECT u.id, u.username, u.is_admin, u.totp_secret IS NOT NULL AS two_factor,
         (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
         (SELECT COUNT(*) FROM progress p WHERE p.user_id = u.id AND p.watched = 1) AS watched
       FROM users u ORDER BY last_seen DESC NULLS LAST, u.username`,
    ).all() as { id: number; username: string; is_admin: number; two_factor: number; last_seen: number | null; watched: number }[];
    const memory = process.memoryUsage();
    // Resident memory reads as 0 where /proc isn't fully there (for example under CPU emulation); the heap is the next best figure.
    const memoryUsed = memory.rss || memory.heapTotal + memory.external;
    sendJson(res, 200, {
      server: { version: VERSION, startedAt: now - Math.round(process.uptime() * 1000), node: process.version, platform: `${process.platform} ${process.arch}`, memory: memoryUsed },
      activity: {
        ...libraries.activity(),
        intros: ctx.markers.activity(),
        thumbnails: ctx.trickplay.activity(),
        conversions: converting.length,
      },
      playing,
      libraries: libraryStats.map(row => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        titles: row.titles,
        episodes: row.episodes,
        bytes: row.bytes,
        hours: Math.round(row.seconds / 3600),
        waitingForLookup: row.waiting,
        unmatched: row.unmatched,
        missingPosters: row.no_poster,
        lastScanAt: row.last_scan_at,
        busy: views.get(row.id)?.scanning ?? false,
        lastResult: views.get(row.id)?.lastResult ?? null,
      })),
      users: users.map(user => ({ id: user.id, username: user.username, isAdmin: !!user.is_admin, twoFactor: !!user.two_factor, lastSeenAt: user.last_seen, watched: user.watched })),
      events: listEvents(db).slice(0, 8),
    });
  });

  // ---- Server settings ----------------------------------------------------------

  /** A settings failure carries a status and a message for the admin. */
  const viaSettings = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof SettingError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };
  const settingsView = () => ({
    settings: ctx.settings.view(),
    metadataSources: ctx.metadata.sources(),
    openSubtitles: ctx.openSubtitles.status(),
  });

  router.add('GET', '/api/admin/settings', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, settingsView());
  });

  router.add('PUT', '/api/admin/settings', async (req, res) => {
    const { user } = ctx.requireAdmin(req);
    const body = await readJson(req);
    await viaSettings(() => ctx.settings.update(body));
    // Which settings changed, never their values: keys stay out of the log.
    logEvent(db, 'settings_changed', { userId: user.id, ip: ctx.ip(req), detail: Object.keys(body).join(', ').slice(0, 200) });
    sendJson(res, 200, settingsView());
  });

  // Checks a key without saving it, or the saved one when none is sent.
  router.add('POST', '/api/admin/settings/check', async (req, res) => {
    ctx.requireAdmin(req);
    const body = await readJson(req);
    if (body.name !== 'tmdbKey' && body.name !== 'openSubtitlesKey') throw new HttpError(400, 'Only API keys can be checked.');
    await viaSettings(() => ctx.settings.check(body.name as 'tmdbKey' | 'openSubtitlesKey', typeof body.key === 'string' && body.key.trim() ? body.key : undefined));
    sendJson(res, 200, { ok: true });
  });

  // ---- Libraries --------------------------------------------------------------

  router.add('GET', '/api/admin/folders', async (req, res) => {
    ctx.requireAdmin(req);
    const folder = new URL(req.url ?? '/', 'http://local').searchParams.get('path');
    if (folder !== null && (folder.length > 1024 || folder.includes('\0'))) throw new HttpError(400, 'Invalid folder.');
    try {
      sendJson(res, 200, await libraries.browse(folder || null));
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
  });

  router.add('POST', '/api/libraries', async (req, res) => {
    const { user: admin } = ctx.requireAdmin(req);
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 64) throw new HttpError(400, 'Give the library a name up to 64 characters.');
    if (!['movies', 'shows', 'music', 'audiobooks'].includes(body.kind as string)) throw new HttpError(400, 'Choose Movies, TV Shows, Music or Audiobooks.');
    if (typeof body.path !== 'string' || !body.path.trim() || body.path.length > 1024) throw new HttpError(400, 'Enter the folder path.');
    let library;
    try {
      library = await libraries.add(name, body.kind as LibraryKind, body.path.trim());
    } catch (error) {
      const message = (error as Error).message;
      throw new HttpError(400, message.includes('UNIQUE') ? 'That folder is already a library.' : message);
    }
    logEvent(db, 'library_added', { userId: admin.id, username: admin.username, ip: ctx.ip(req), detail: `${library.name}: ${library.path}` });
    sendJson(res, 201, library);
  });

  router.add('DELETE', '/api/libraries/:id', (req, res, params) => {
    const { user: admin } = ctx.requireAdmin(req);
    const library = libraries.get(ctx.idParam(params.id));
    if (!library) throw new HttpError(404, 'Library not found.');
    libraries.remove(library.id);
    logEvent(db, 'library_removed', { userId: admin.id, username: admin.username, ip: ctx.ip(req), detail: `${library.name}: ${library.path}` });
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/libraries/:id/scan', (req, res, params) => {
    ctx.requireAdmin(req);
    const id = ctx.idParam(params.id);
    if (!libraries.get(id)) throw new HttpError(404, 'Library not found.');
    libraries.scan(id, { full: true });
    sendJson(res, 202, { queued: true });
  });

  router.add('POST', '/api/libraries/:id/refresh-metadata', (req, res, params) => {
    ctx.requireAdmin(req);
    const id = ctx.idParam(params.id);
    if (!libraries.get(id)) throw new HttpError(404, 'Library not found.');
    libraries.refreshMetadata(id);
    sendJson(res, 202, { queued: true });
  });
}
