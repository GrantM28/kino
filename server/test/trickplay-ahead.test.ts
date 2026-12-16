/**
 * Seek previews are made before they're needed: when a title is opened, and
 * for the next episode while one plays.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let shows: string;
const asked: number[] = [];

before(async () => {
  server = await startServer();
  shows = path.join(server.root, 'tv');
  for (const name of ['Severance - S01E01.mkv', 'Severance - S01E02.mkv']) {
    fs.mkdirSync(path.join(shows, 'Severance'), { recursive: true });
    fs.writeFileSync(path.join(shows, 'Severance', name), 'x');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
  server.app.context.trickplay.status = file => {
    asked.push(file.id);
    return { pending: true };
  };
});

after(() => server.close());

const episodeId = (name: string) => (server.app.db.prepare('SELECT id FROM items WHERE path = ?').get(path.join(shows, 'Severance', name)) as { id: number }).id;

test('opening a title asks for its previews, and playing an episode asks for the next one too', async () => {
  const first = episodeId('Severance - S01E01.mkv');
  const second = episodeId('Severance - S01E02.mkv');
  await admin.call('GET', `/api/items/${first}`);
  assert.deepEqual(asked, [first]);
  asked.length = 0;
  await admin.call('POST', `/api/items/${first}/playback`, { capabilities: {} });
  assert.ok(asked.includes(second), 'the next episode is queued while this one plays');
});
