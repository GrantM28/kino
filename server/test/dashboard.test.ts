/** The admin dashboard: what the server is doing, who is watching, and library totals. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let viewer: Client;
let heat: number;

before(async () => {
  server = await startServer();
  for (const name of ['Heat (1995)', 'Alien (1979)']) {
    fs.mkdirSync(path.join(server.root, 'movies', name), { recursive: true });
    fs.writeFileSync(path.join(server.root, 'movies', name, `${name}.mkv`), 'x'.repeat(1000));
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: path.join(server.root, 'movies') });
  await server.app.libraries.idle();
  heat = (server.app.context.db.prepare("SELECT id FROM items WHERE title = 'Heat'").get() as { id: number }).id;
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(() => server.close());

test('only admins see the dashboard', async () => {
  assert.equal((await viewer.call('GET', '/api/admin/dashboard')).status, 403);
});

test('it shows the server, an idle queue, library totals and users', async () => {
  const { status, data } = await admin.call('GET', '/api/admin/dashboard');
  assert.equal(status, 200);
  assert.match(data.server.version, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof data.server.memory, 'number');
  assert.equal(data.activity.task, null);
  assert.deepEqual(data.activity.waitingScans, []);
  const [library] = data.libraries;
  assert.deepEqual([library.name, library.titles, library.bytes, library.busy], ['Movies', 2, 2000, false]);
  assert.deepEqual(data.users.map((user: { username: string }) => user.username).sort(), ['owner', 'viewer']);
});

test('someone watching appears under now playing, and leaves it once finished', async () => {
  await viewer.call('PUT', `/api/items/${heat}/progress`, { position: 120, duration: 6000 });
  let { data } = await admin.call('GET', '/api/admin/dashboard');
  assert.deepEqual(data.playing.map((one: { username: string; title: string; method: string }) => [one.username, one.title, one.method]), [['viewer', 'Heat', 'direct']]);
  await viewer.call('PUT', `/api/items/${heat}/progress`, { position: 5990, duration: 6000 });
  ({ data } = await admin.call('GET', '/api/admin/dashboard'));
  assert.deepEqual(data.playing, []);
});
