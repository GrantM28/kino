/**
 * Changing a title by hand (admins): its details, and its artwork chosen
 * from a source, uploaded, or removed. Also favorites, which anyone can set.
 */
import { canAccess } from '../access.ts';
import type { User } from '../auth.ts';
import { getItem, setFavorite } from '../catalog.ts';
import type { Context } from '../context.ts';
import { ARTWORK_TYPES, cleanFieldEdits, EditError, FIELD_NAMES, IMAGES_FOR, type ImageType, readEdits, saveEdits } from '../edits.ts';
import { HttpError, readJson, sendJson } from '../http.ts';
import { logEvent } from '../security.ts';

const MAX_UPLOAD = 15 * 1024 * 1024;

export function editingRoutes(ctx: Context): void {
  const { router, db } = ctx;

  /** The movie, show or episode an admin is editing. */
  const target = (user: User, rawId: string | undefined) => {
    const id = ctx.idParam(rawId);
    if (!canAccess(db, user, id)) throw new HttpError(404, 'Not found.');
    const item = getItem(db, user, id);
    if (!item) throw new HttpError(404, 'Not found.');
    return item;
  };
  const imageType = (kind: 'movie' | 'show' | 'episode', raw: string | undefined): ImageType => {
    const type = ARTWORK_TYPES.find(entry => entry === raw);
    if (!type || !IMAGES_FOR[kind].includes(type)) throw new HttpError(404, 'Not found.');
    return type;
  };
  const viaEdit = async <T>(run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof EditError) throw new HttpError(400, error.message);
      throw error;
    }
  };

  /** What the editor shows: the current values, which of them were set by hand, and the artwork. */
  const editorView = (user: User, id: number) => {
    const item = getItem(db, user, id)!;
    const extras = db.prepare('SELECT tagline FROM items WHERE id = ?').get(id) as { tagline: string | null };
    const edits = readEdits(db, id);
    return {
      kind: item.kind,
      fields: { title: item.title, year: item.year, overview: item.overview, tagline: extras.tagline, genres: item.genres, rating: item.rating, contentRating: item.contentRating },
      editable: item.kind === 'episode' ? ['title', 'overview'] : FIELD_NAMES,
      edited: Object.keys(edits),
      images: Object.fromEntries(IMAGES_FOR[item.kind].map(type => [type, type === 'poster' ? item.poster : type === 'backdrop' ? item.backdrop : item.logo])),
      source: (db.prepare('SELECT metadata_source FROM items WHERE id = ?').get(id) as { metadata_source: string | null }).metadata_source,
    };
  };

  router.add('GET', '/api/items/:id/edit', (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    sendJson(res, 200, editorView(user, target(user, params.id).id));
  });

  router.add('PUT', '/api/items/:id/edit', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    const body = await readJson(req);
    const changes = await viaEdit(() => cleanFieldEdits(item.kind, body));
    saveEdits(db, item.id, changes);
    logEvent(db, 'metadata_edited', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `${item.title}: ${Object.keys(changes).join(', ')}` });
    sendJson(res, 200, editorView(user, item.id));
  });

  // Back to what the sources say: forgets the hand-set details (not the artwork) and looks the title up again.
  router.add('DELETE', '/api/items/:id/edit', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    try {
      await ctx.metadata.revertFields(item.id);
    } catch (error) {
      throw new HttpError(502, `Couldn't look it up again: ${(error as Error).message}`);
    }
    sendJson(res, 200, editorView(user, item.id));
  });

  const refresh = async (id: number) => {
    try {
      await ctx.metadata.refreshNow(id);
    } catch (error) {
      throw new HttpError(502, `Couldn't look it up again: ${(error as Error).message}`);
    }
  };

  router.add('POST', '/api/items/:id/refresh', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    await refresh(target(user, params.id).id);
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/items/:id/images', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    sendJson(res, 200, await ctx.metadata.imageOptions(item.id));
  });

  router.add('PUT', '/api/items/:id/images/:type', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    const type = imageType(item.kind, params.type);
    const body = await readJson(req, Math.ceil(MAX_UPLOAD * 1.4) + 4096);
    if (typeof body.data === 'string') {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.data)) throw new HttpError(400, 'Send the image as base64.');
      await viaEdit(() => ctx.metadata.uploadImage(item.id, type, Buffer.from(body.data as string, 'base64')));
    } else if (typeof body.url === 'string' && body.url.length <= 500) {
      await viaEdit(() => ctx.metadata.chooseImage(item.id, type, body.url as string));
    } else {
      throw new HttpError(400, 'Choose an image or upload one.');
    }
    sendJson(res, 200, editorView(user, item.id));
  });

  router.add('DELETE', '/api/items/:id/images/:type', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    await ctx.metadata.removeImage(item.id, imageType(item.kind, params.type));
    sendJson(res, 200, editorView(user, item.id));
  });

  router.add('POST', '/api/items/:id/images/:type/reset', async (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    const item = target(user, params.id);
    await ctx.metadata.resetImage(item.id, imageType(item.kind, params.type));
    await refresh(item.id);
    sendJson(res, 200, editorView(user, item.id));
  });

  router.add('PUT', '/api/items/:id/favorite', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const item = target(user, params.id);
    if (item.kind === 'episode') throw new HttpError(404, 'Not found.');
    const body = await readJson(req);
    setFavorite(db, user.id, item.id, body.favorite === true);
    sendJson(res, 200, { favorite: body.favorite === true });
  });
}
