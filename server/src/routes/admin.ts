/**
 * Admin-only routes: user accounts, libraries, the security log, and server
 * activity. The last admin can never be deleted or demoted, so the server
 * cannot be left without anyone able to manage it.
 */
import {
  adminCount, createUser, deleteUser, getUser, listUsers, passwordProblem, revokeSessions, saveTwoFactor, setAdmin, setPassword, setRestrictions, usernameProblem,
} from '../auth.ts';
import { RATING_LIMITS } from '../access.ts';
import type { Context } from '../context.ts';
import { HttpError, readJson, sendJson } from '../http.ts';
import { listEvents, logEvent } from '../security.ts';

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
    if (body.kind !== 'movies' && body.kind !== 'shows') throw new HttpError(400, 'Choose Movies or TV Shows.');
    if (typeof body.path !== 'string' || !body.path.trim() || body.path.length > 1024) throw new HttpError(400, 'Enter the folder path.');
    let library;
    try {
      library = await libraries.add(name, body.kind, body.path.trim());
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
    libraries.scan(id);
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
