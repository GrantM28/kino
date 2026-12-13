/**
 * Watch together: open a room on a title, follow it as a stream of events,
 * and change its shared clock or talk in it. See `rooms.ts`.
 */
import type { Context } from '../context.ts';
import { HttpError, readJson, sendJson } from '../http.ts';
import { MAX_MESSAGE_LENGTH, type RoomService } from '../rooms.ts';

/** Room ids are 16 random bytes in base64url. */
const roomId = (value: string | undefined): string => {
  if (!value || !/^[\w-]{22}$/.test(value)) throw new HttpError(404, 'This room has ended or isn\'t available to you.');
  return value;
};

const position = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new HttpError(400, 'Send a position in seconds.');
  return value;
};

export function roomRoutes(ctx: Context, rooms: RoomService): void {
  const { router } = ctx;

  router.add('POST', '/api/rooms', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    const id = rooms.create(user, ctx.idParam(String(body.itemId)), body.position === undefined ? 0 : position(body.position));
    sendJson(res, 201, rooms.snapshot(user, id));
  });

  router.add('GET', '/api/rooms/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, rooms.snapshot(user, roomId(params.id)));
  });

  router.add('GET', '/api/rooms/:id/events', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    rooms.join(req, res, user, roomId(params.id), () => ctx.currentUser(req));
  });

  router.add('POST', '/api/rooms/:id/state', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.playing !== 'boolean') throw new HttpError(400, 'Say whether it is playing.');
    const itemId = body.itemId === undefined ? undefined : ctx.idParam(String(body.itemId));
    sendJson(res, 200, rooms.update(user, roomId(params.id), { playing: body.playing, position: position(body.position), itemId }));
  });

  router.add('POST', '/api/rooms/:id/messages', async (req, res, params) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
    if (!text) throw new HttpError(400, 'Write a message.');
    if (text.length > MAX_MESSAGE_LENGTH) throw new HttpError(400, `Keep messages under ${MAX_MESSAGE_LENGTH} characters.`);
    sendJson(res, 201, rooms.say(user, roomId(params.id), text));
  });
}
