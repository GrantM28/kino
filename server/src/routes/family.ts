/**
 * Screen time, watch history and stats: each profile sees its own, and an
 * admin can see anyone's and set their kids mode and limits (through
 * PATCH /api/users/:id).
 */
import { getUser, type User } from '../auth.ts';
import { getItem } from '../catalog.ts';
import type { Context } from '../context.ts';
import { HttpError, sendJson } from '../http.ts';

export function familyRoutes(ctx: Context): void {
  const { db, router } = ctx;

  /** The profile asked about: yourself, or (for an admin) anyone. */
  const whose = (req: Parameters<Context['requireUser']>[0], id: string | undefined): User => {
    const { user } = ctx.requireUser(req);
    if (id === undefined) return user;
    if (!user.isAdmin) throw new HttpError(403, 'Only admins can see other profiles.');
    const target = getUser(db, ctx.idParam(id));
    if (!target) throw new HttpError(404, 'User not found.');
    return target;
  };

  const history = (user: User, url: string | undefined) => {
    const params = new URL(url ?? '/', 'http://local').searchParams;
    const limit = Math.min(100, Math.max(1, Number(params.get('limit')) || 50));
    const before = Number(params.get('before')) || null;
    return ctx.family.history(user.id, limit, before).flatMap(entry => {
      const item = getItem(db, user, entry.itemId);
      return item ? [{ ...entry, item }] : [];
    });
  };

  router.add('GET', '/api/account/screen-time', (req, res) => {
    sendJson(res, 200, ctx.family.screenTime(whose(req, undefined).id));
  });
  router.add('GET', '/api/account/history', (req, res) => {
    sendJson(res, 200, history(whose(req, undefined), req.url));
  });
  router.add('GET', '/api/account/stats', (req, res) => {
    sendJson(res, 200, ctx.family.stats(whose(req, undefined).id));
  });

  router.add('GET', '/api/users/:id/history', (req, res, params) => {
    sendJson(res, 200, history(whose(req, params.id), req.url));
  });
  router.add('GET', '/api/users/:id/stats', (req, res, params) => {
    const user = whose(req, params.id);
    sendJson(res, 200, { ...ctx.family.stats(user.id), screenTime: ctx.family.screenTime(user.id) });
  });
}
