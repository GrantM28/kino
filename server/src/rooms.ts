/**
 * Watch together: rooms where several people play one title in step.
 *
 * A room lives in memory only; a restart ends it. Its id is 128 random bits
 * and is the whole invitation, but it is not enough by itself: whoever opens
 * it must be signed in and allowed to see the room's title. That is checked
 * on every request and again on every heartbeat of an open event stream, so
 * signing out, locking a profile, or losing access to the title drops a
 * viewer from the room within seconds.
 *
 * The room keeps one shared clock: whether it is playing, and at which
 * position it was at a given server time. Everyone may play, pause, seek or
 * move to another title (one everyone present may see); each change goes to
 * every viewer over Server-Sent Events, which browsers reconnect by themselves.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { canAccess } from './access.ts';
import type { Avatar, User } from './auth.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

const MAX_ROOMS = 100;
const MAX_VIEWERS = 20;
const MAX_MESSAGES = 50;
export const MAX_MESSAGE_LENGTH = 500;
const HEARTBEAT_MS = 20_000;
/** An empty room is kept this long, so a reload or the next episode can rejoin it. */
const EMPTY_ROOM_MS = 10 * 60_000;
const MAX_ROOM_AGE_MS = 24 * 3_600_000;
/** At most this many changes or messages per viewer in each window. */
const RATE_LIMIT = { count: 30, windowMs: 10_000 };

export interface RoomState {
  itemId: number;
  playing: boolean;
  /** Seconds into the title at `at`. */
  position: number;
  /** Server time in ms when `position` was true. */
  at: number;
  /** Who made the last change, or null for the room's start. */
  by: string | null;
  byId: number | null;
  /** What the last change was. */
  action: 'start' | 'play' | 'pause' | 'seek' | 'title';
}

export interface Viewer {
  userId: number;
  name: string;
  avatar: Avatar;
}

export interface Message {
  id: number;
  userId: number;
  name: string;
  avatar: Avatar;
  text: string;
  at: number;
}

interface Connection {
  res: ServerResponse;
  /** Who this stream belongs to, checked again on each heartbeat. */
  check: () => User | null;
  userId: number;
}

interface Room {
  id: string;
  createdAt: number;
  emptySince: number | null;
  state: RoomState;
  connections: Set<Connection>;
  messages: Message[];
  nextMessage: number;
  recent: Map<number, number[]>;
}

const viewerOf = (user: User): Viewer => ({ userId: user.id, name: user.username, avatar: user.avatar });

export class RoomService {
  private rooms = new Map<string, Room>();
  private timer: NodeJS.Timeout;
  private db: Db;

  constructor(db: Db) {
    this.db = db;
    this.timer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.timer.unref();
  }

  /** Opens a room on `itemId`, paused at `position`. */
  create(user: User, itemId: number, position: number): string {
    this.requireTitle(user, itemId);
    this.prune();
    if (this.rooms.size >= MAX_ROOMS) throw new HttpError(503, 'Too many rooms are open. Try again later.');
    const id = randomBytes(16).toString('base64url');
    this.rooms.set(id, {
      id,
      createdAt: Date.now(),
      emptySince: Date.now(),
      state: { itemId, playing: false, position: clampPosition(position), at: Date.now(), by: null, byId: null, action: 'start' },
      connections: new Set(),
      messages: [],
      nextMessage: 1,
      recent: new Map(),
    });
    return id;
  }

  /** The room as `user` sees it; a room they may not join does not exist for them. */
  snapshot(user: User, id: string): { id: string; state: RoomState; viewers: Viewer[]; messages: Message[]; now: number } {
    const room = this.room(user, id);
    return { id: room.id, state: room.state, viewers: this.viewers(room), messages: room.messages, now: Date.now() };
  }

  /** Sets the shared clock: play, pause, seek, or move everyone to another title. */
  update(user: User, id: string, change: { playing: boolean; position: number; itemId?: number }): RoomState {
    const room = this.room(user, id);
    this.limit(room, user);
    const itemId = change.itemId ?? room.state.itemId;
    if (itemId !== room.state.itemId) {
      this.requireTitle(user, itemId);
      // Only a title everyone here may see; otherwise someone would be left behind.
      for (const connection of room.connections) {
        const viewer = connection.check();
        if (viewer && !canAccess(this.db, viewer, itemId)) throw new HttpError(403, 'Someone in this room can\'t watch that title.');
      }
    }
    const previous = room.state;
    const action: RoomState['action'] = itemId !== previous.itemId ? 'title' : change.playing !== previous.playing ? (change.playing ? 'play' : 'pause') : 'seek';
    room.state = { itemId, playing: change.playing, position: clampPosition(change.position), at: Date.now(), by: user.username, byId: user.id, action };
    this.broadcast(room, 'state', room.state);
    return room.state;
  }

  /** Adds a chat message, shown to everyone as plain text. */
  say(user: User, id: string, text: string): Message {
    const room = this.room(user, id);
    this.limit(room, user);
    const message: Message = { id: room.nextMessage++, userId: user.id, name: user.username, avatar: user.avatar, text, at: Date.now() };
    room.messages.push(message);
    if (room.messages.length > MAX_MESSAGES) room.messages.shift();
    this.broadcast(room, 'message', message);
    return message;
  }

  /**
   * Streams the room's changes to one viewer until they leave. `check` gives
   * the viewer's user as of now, or null once they are signed out.
   */
  join(req: IncomingMessage, res: ServerResponse, user: User, id: string, check: () => User | null): void {
    const room = this.room(user, id);
    const viewers = new Set([...room.connections].map(connection => connection.userId));
    if (!viewers.has(user.id) && viewers.size >= MAX_VIEWERS) throw new HttpError(403, 'This room is full.');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      // Proxies such as nginx would otherwise hold events back.
      'X-Accel-Buffering': 'no',
    });
    const connection: Connection = { res, check, userId: user.id };
    room.connections.add(connection);
    room.emptySince = null;
    send(res, 'hello', { you: user.id, state: room.state, viewers: this.viewers(room), messages: room.messages, now: Date.now() });
    this.broadcast(room, 'viewers', this.viewers(room));
    const leave = () => {
      if (!room.connections.delete(connection)) return;
      if (!room.connections.size) room.emptySince = Date.now();
      this.broadcast(room, 'viewers', this.viewers(room));
    };
    req.on('close', leave);
    res.on('close', leave);
  }

  /** Ends every stream, for shutdown. */
  close(): void {
    clearInterval(this.timer);
    for (const room of this.rooms.values()) for (const connection of room.connections) connection.res.end();
    this.rooms.clear();
  }

  private room(user: User, id: string): Room {
    const room = this.rooms.get(id);
    if (!room || !canAccess(this.db, user, room.state.itemId)) throw new HttpError(404, 'This room has ended or isn\'t available to you.');
    return room;
  }

  private requireTitle(user: User, itemId: number): void {
    const row = this.db.prepare('SELECT kind FROM items WHERE id = ?').get(itemId) as { kind: string } | undefined;
    if (!row || !canAccess(this.db, user, itemId)) throw new HttpError(404, 'Not found.');
    if (row.kind === 'show') throw new HttpError(400, 'Pick an episode to watch together.');
  }

  private viewers(room: Room): Viewer[] {
    const seen = new Map<number, Viewer>();
    for (const connection of room.connections) {
      const user = connection.check();
      if (user && !seen.has(user.id)) seen.set(user.id, viewerOf(user));
    }
    return [...seen.values()];
  }

  private limit(room: Room, user: User): void {
    const now = Date.now();
    const recent = (room.recent.get(user.id) ?? []).filter(at => now - at < RATE_LIMIT.windowMs);
    if (recent.length >= RATE_LIMIT.count) throw new HttpError(429, 'Slow down a little.');
    recent.push(now);
    room.recent.set(user.id, recent);
  }

  private broadcast(room: Room, event: string, data: unknown): void {
    for (const connection of room.connections) send(connection.res, event, data);
  }

  /** Keeps streams open through proxies, drops viewers who lost access, and ends idle rooms. */
  heartbeat(): void {
    for (const room of this.rooms.values()) {
      let dropped = false;
      for (const connection of room.connections) {
        const user = connection.check();
        if (!user || user.id !== connection.userId || !canAccess(this.db, user, room.state.itemId)) {
          send(connection.res, 'gone', { reason: 'You no longer have access to this room.' });
          connection.res.end();
          room.connections.delete(connection);
          dropped = true;
        } else {
          connection.res.write(': ping\n\n');
        }
      }
      if (dropped) {
        if (!room.connections.size) room.emptySince = Date.now();
        this.broadcast(room, 'viewers', this.viewers(room));
      }
    }
    this.prune();
  }

  private prune(): void {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      const idle = room.emptySince !== null && now - room.emptySince > EMPTY_ROOM_MS;
      if (idle || now - room.createdAt > MAX_ROOM_AGE_MS) {
        for (const connection of room.connections) {
          send(connection.res, 'gone', { reason: 'This room has ended.' });
          connection.res.end();
        }
        this.rooms.delete(room.id);
      }
    }
  }
}

function send(res: ServerResponse, event: string, data: unknown): void {
  if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const clampPosition = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(value, 7 * 24 * 3600)) : 0);
