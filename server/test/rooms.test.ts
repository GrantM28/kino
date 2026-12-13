/**
 * Watch together: rooms keep one shared clock for everyone in them, stream
 * every change and chat message, and admit only people who may see the
 * room's title, checking again while they stay.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let owner: Client;
let viewer: Client;
let episodes: number[];
let movie: number;

/** Follows a room's event stream, handing out events in order. */
async function follow(client: Client, room: string) {
  const controller = new AbortController();
  const res = await fetch(`${server.base}/api/rooms/${room}/events`, { headers: { cookie: client.cookie }, signal: controller.signal });
  const events: { event: string; data: any }[] = [];
  const waiting: (() => void)[] = [];
  let ended = false;
  if (res.ok) {
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let split;
          while ((split = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            const event = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (event && data) events.push({ event, data: JSON.parse(data) });
            waiting.splice(0).forEach(wake => wake());
          }
        }
      } catch {
        // Aborted.
      }
      ended = true;
      waiting.splice(0).forEach(wake => wake());
    })();
  }
  return {
    status: res.status,
    get ended() {
      return ended;
    },
    /** The next event called `name`, skipping others. */
    async next(name: string): Promise<any> {
      const deadline = Date.now() + 3000;
      for (;;) {
        const index = events.findIndex(event => event.event === name);
        if (index >= 0) return events.splice(0, index + 1).pop()!.data;
        if (ended || Date.now() > deadline) throw new Error(`no ${name} event`);
        await new Promise<void>(resolve => {
          waiting.push(resolve);
          setTimeout(resolve, 200);
        });
      }
    },
    /** The next event called `name` that passes `check`. */
    async until(name: string, check: (data: any) => boolean): Promise<any> {
      for (;;) {
        const data = await this.next(name);
        if (check(data)) return data;
      }
    },
    close: () => controller.abort(),
  };
}

before(async () => {
  server = await startServer();
  const write = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
  };
  const shows = path.join(server.root, 'tv');
  const movies = path.join(server.root, 'movies');
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E01.mkv'));
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E02.mkv'));
  write(path.join(movies, 'Heat (1995).mkv'));
  owner = server.client();
  await owner.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  const showsLibrary = (await owner.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows })).data.id;
  await owner.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
  const db = server.app.context.db;
  episodes = (db.prepare("SELECT id FROM items WHERE kind = 'episode' ORDER BY episode").all() as { id: number }[]).map(row => row.id);
  movie = (db.prepare("SELECT id FROM items WHERE kind = 'movie'").get() as { id: number }).id;
  // A friend who may watch TV but not the movies.
  const friendId = (await owner.call('POST', '/api/users', { username: 'friend', password: 'a long viewing pass' })).data.id;
  assert.equal((await owner.call('PATCH', `/api/users/${friendId}`, { libraries: [showsLibrary] })).status, 200);
  viewer = server.client();
  assert.equal((await viewer.call('POST', '/api/login', { username: 'friend', password: 'a long viewing pass' })).status, 200);
});

after(() => server.close());

test('a room is opened on an episode or movie the opener may see', async () => {
  assert.equal((await server.client().call('POST', '/api/rooms', { itemId: episodes[0] })).status, 401);
  assert.equal((await viewer.call('POST', '/api/rooms', { itemId: movie })).status, 404, 'a title hidden from them');
  assert.equal((await owner.call('POST', '/api/rooms', { itemId: 99999 })).status, 404);
  const showId = (server.app.context.db.prepare("SELECT id FROM items WHERE kind = 'show'").get() as { id: number }).id;
  assert.equal((await owner.call('POST', '/api/rooms', { itemId: showId })).status, 400, 'a show, not an episode');
  const created = await owner.call('POST', '/api/rooms', { itemId: episodes[0], position: 42 });
  assert.equal(created.status, 201);
  assert.match(created.data.id, /^[\w-]{22}$/);
  assert.deepEqual({ itemId: created.data.state.itemId, playing: created.data.state.playing, position: created.data.state.position }, { itemId: episodes[0], playing: false, position: 42 });
});

test('everyone in a room sees play, pause, seek and chat as they happen', async () => {
  const room = (await owner.call('POST', '/api/rooms', { itemId: episodes[0] })).data.id as string;
  const ownerStream = await follow(owner, room);
  const viewerStream = await follow(viewer, room);
  assert.equal(viewerStream.status, 200);
  const hello = await viewerStream.next('hello');
  assert.equal(hello.state.itemId, episodes[0]);
  assert.equal(typeof hello.you, 'number');
  const viewers = await ownerStream.until('viewers', list => list.length === 2);
  assert.deepEqual(viewers.map((one: { name: string }) => one.name).sort(), ['friend', 'owner']);

  assert.equal((await owner.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 30 })).status, 200);
  const played = await viewerStream.next('state');
  assert.deepEqual({ playing: played.playing, position: played.position, by: played.by, action: played.action }, { playing: true, position: 30, by: 'owner', action: 'play' });

  await ownerStream.next('state');
  await viewer.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 95 });
  assert.equal((await ownerStream.next('state')).action, 'seek');
  await viewer.call('POST', `/api/rooms/${room}/state`, { playing: false, position: 96 });
  assert.deepEqual(await ownerStream.next('state').then(state => [state.action, state.by]), ['pause', 'friend']);

  assert.equal((await viewer.call('POST', `/api/rooms/${room}/messages`, { text: '  <b>snacks?</b>\u0007 ' })).status, 201);
  const message = await ownerStream.next('message');
  assert.equal(message.text, '<b>snacks?</b>', 'kept as plain text, trimmed, control characters removed');
  assert.equal(message.name, 'friend');
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/messages`, { text: '   ' })).status, 400);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/messages`, { text: 'x'.repeat(501) })).status, 400);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/state`, { playing: 'yes', position: 1 })).status, 400);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/state`, { playing: true, position: -5 })).status, 400);

  // A late arrival gets the conversation so far.
  assert.equal((await owner.call('GET', `/api/rooms/${room}`)).data.messages.length, 1);
  ownerStream.close();
  viewerStream.close();
});

test('the room moves on together, but only to a title everyone present may see', async () => {
  const room = (await owner.call('POST', '/api/rooms', { itemId: episodes[0] })).data.id as string;
  const viewerStream = await follow(viewer, room);
  await viewerStream.next('hello');
  const blocked = await owner.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 0, itemId: movie });
  assert.equal(blocked.status, 403);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 0, itemId: movie })).status, 404, 'nor a title the mover may not see');
  assert.equal((await owner.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 0, itemId: episodes[1] })).status, 200);
  const moved = await viewerStream.next('state');
  assert.deepEqual([moved.itemId, moved.action], [episodes[1], 'title']);
  viewerStream.close();
});

test('a room on a title someone may not see does not exist for them', async () => {
  const room = (await owner.call('POST', '/api/rooms', { itemId: movie })).data.id as string;
  assert.equal((await viewer.call('GET', `/api/rooms/${room}`)).status, 404);
  assert.equal((await follow(viewer, room)).status, 404);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/messages`, { text: 'hi' })).status, 404);
  assert.equal((await owner.call('GET', '/api/rooms/not-a-room')).status, 404);
  assert.equal((await owner.call('GET', `/api/rooms/${'A'.repeat(22)}`)).status, 404);
});

test('signing out drops a viewer from the room at the next heartbeat', async () => {
  const friend = server.client();
  await friend.call('POST', '/api/login', { username: 'friend', password: 'a long viewing pass' });
  const room = (await owner.call('POST', '/api/rooms', { itemId: episodes[0] })).data.id as string;
  const ownerStream = await follow(owner, room);
  await ownerStream.next('hello');
  const friendStream = await follow(friend, room);
  await friendStream.next('hello');
  await ownerStream.until('viewers', list => list.length === 2);
  const cookie = friend.cookie;
  await friend.call('POST', '/api/logout');
  // The stream still holds the old cookie; the heartbeat finds its session gone.
  assert.ok(cookie);
  server.app.rooms.heartbeat();
  assert.match((await friendStream.next('gone')).reason, /no longer have access/);
  assert.deepEqual((await ownerStream.next('viewers')).map((one: { name: string }) => one.name), ['owner']);
  ownerStream.close();
});

test('changes and messages are rate limited per viewer', async () => {
  const room = (await owner.call('POST', '/api/rooms', { itemId: episodes[0] })).data.id as string;
  const statuses: number[] = [];
  for (let index = 0; index < 32; index++) statuses.push((await owner.call('POST', `/api/rooms/${room}/state`, { playing: index % 2 === 0, position: index })).status);
  assert.equal(statuses.filter(status => status === 200).length, 30);
  assert.equal(statuses.at(-1), 429);
  assert.equal((await viewer.call('POST', `/api/rooms/${room}/state`, { playing: true, position: 1 })).status, 200, 'others are unaffected');
});
