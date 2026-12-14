/** The media info panel: file details for everyone who may watch; the server path for admins only. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let viewer: Client;
let movie: number;
let other: number;

before(async () => {
  server = await startServer();
  for (const [lib, name] of [['movies', 'Heat (1995)'], ['kids', 'Up (2009)']] as const) {
    const folder = path.join(server.root, lib, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${name}.mkv`), 'x'.repeat(2048));
    if (lib === 'movies') fs.writeFileSync(path.join(folder, `${name}.en.srt`), '1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  const movies = (await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: path.join(server.root, 'movies') })).data.id;
  await admin.call('POST', '/api/libraries', { name: 'Kids', kind: 'movies', path: path.join(server.root, 'kids') });
  await server.app.libraries.idle();
  const db = server.app.context.db;
  movie = (db.prepare("SELECT id FROM items WHERE title = 'Heat'").get() as { id: number }).id;
  other = (db.prepare("SELECT id FROM items WHERE title = 'Up'").get() as { id: number }).id;
  const viewerId = (await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' })).data.id;
  await admin.call('PATCH', `/api/users/${viewerId}`, { libraries: [movies] });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(() => server.close());

test('admins see the file, its location and its subtitle files', async () => {
  const info = await admin.call('GET', `/api/items/${movie}/media-info`);
  assert.equal(info.status, 200);
  assert.equal(info.data.fileName, 'Heat (1995).mkv');
  assert.equal(info.data.path, path.join(server.root, 'movies', 'Heat (1995)', 'Heat (1995).mkv'));
  assert.equal(info.data.size, 2048);
  assert.equal(info.data.library, 'Movies');
  assert.equal(info.data.probed, false, 'no ffprobe here');
  assert.deepEqual(info.data.subtitles.map((track: { label: string; kind: string }) => [track.label, track.kind]), [['English', 'file']]);
  assert.ok(info.data.subtitles[0].path.endsWith('Heat (1995).en.srt'));
});

test('viewers see the same details without server paths, and nothing for titles hidden from them', async () => {
  const info = await viewer.call('GET', `/api/items/${movie}/media-info`);
  assert.equal(info.status, 200);
  assert.equal(info.data.path, null);
  assert.equal(info.data.subtitles[0].path, null);
  assert.ok(!JSON.stringify(info.data).includes(server.root), 'no folder appears anywhere');
  assert.equal((await viewer.call('GET', `/api/items/${other}/media-info`)).status, 404);
});
