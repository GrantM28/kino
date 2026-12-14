/**
 * The sign-in poster wall shows library posters only to a device where
 * someone has signed in before, and only of titles every profile remembered
 * there may see.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let ids: { family: number; grown: number };

before(async () => {
  server = await startServer();
  const movies = path.join(server.root, 'movies');
  for (const name of ['Paddington (2014).mkv', 'Heat (1995).mkv']) {
    fs.mkdirSync(movies, { recursive: true });
    fs.writeFileSync(path.join(movies, name), 'x');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
  const db = server.app.context.db;
  const id = (title: string) => (db.prepare('SELECT id FROM items WHERE title = ?').get(title) as { id: number }).id;
  ids = { family: id('Paddington'), grown: id('Heat') };
  const images = server.app.context.metadata.imagesPath;
  fs.mkdirSync(images, { recursive: true });
  for (const [itemId, rating] of [[ids.family, 'PG'], [ids.grown, 'R']] as const) {
    fs.writeFileSync(path.join(images, `${itemId}-poster.jpg`), `poster ${itemId}`);
    db.prepare('UPDATE items SET poster = ?, content_rating = ? WHERE id = ?').run(`${itemId}-poster.jpg`, rating, itemId);
  }
});

after(() => server.close());

const wall = async (client: Client) => ((await client.call('GET', '/api/profiles/art')).data as string[]).sort();

test('a device nobody has signed in on gets no posters', async () => {
  const stranger = server.client();
  assert.deepEqual(await wall(stranger), []);
  assert.equal((await stranger.call('GET', `/api/profiles/art/${ids.family}`)).status, 404);
});

test('a known device gets posters, even with nobody active, and can load them', async () => {
  const device = server.client();
  await device.call('POST', '/api/login', { username: 'owner', password: 'correct horse battery' });
  // Leaving the profile keeps it remembered on the device, as on the picker.
  await device.call('POST', '/api/profiles/leave');
  assert.deepEqual(await wall(device), [`/api/profiles/art/${ids.family}`, `/api/profiles/art/${ids.grown}`].sort());
  const image = await device.call('GET', `/api/profiles/art/${ids.grown}`);
  assert.equal(image.status, 200);
  assert.equal(image.data, `poster ${ids.grown}`);
});

test('with a kid\'s profile on the device, only titles the kid may see appear', async () => {
  const kidId = (await admin.call('POST', '/api/users', { username: 'kiddo', password: 'a long kid password' })).data.id;
  await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'PG' });
  const device = server.client();
  await device.call('POST', '/api/login', { username: 'owner', password: 'correct horse battery' });
  await device.call('POST', '/api/login', { username: 'kiddo', password: 'a long kid password' });
  assert.deepEqual(await wall(device), [`/api/profiles/art/${ids.family}`]);
  assert.equal((await device.call('GET', `/api/profiles/art/${ids.grown}`)).status, 404);
});

test('signing out of the last profile forgets the device', async () => {
  const device = server.client();
  await device.call('POST', '/api/login', { username: 'owner', password: 'correct horse battery' });
  await device.call('POST', '/api/logout');
  assert.deepEqual(await wall(device), []);
});
