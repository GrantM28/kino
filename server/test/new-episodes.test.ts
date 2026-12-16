/**
 * The New episodes row lists shows someone is watching that got episodes
 * since, and the audio and subtitles picked in one episode carry to the rest
 * of the show without changing the viewer's general setting.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let shows: string;

function write(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
}

before(async () => {
  server = await startServer();
  shows = path.join(server.root, 'tv');
  write(path.join(shows, 'Severance', 'Severance - S01E01.mkv'));
  write(path.join(shows, 'Severance', 'Severance - S01E02.mkv'));
  write(path.join(shows, 'Fargo', 'Fargo - S01E01.mkv'));
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
});

after(() => server.close());

const episodeId = (file: string) => (server.app.db.prepare('SELECT id FROM items WHERE path = ?').get(path.join(shows, file)) as { id: number }).id;

test('a show gets onto New episodes once an episode arrives after the viewer last watched it', async () => {
  const first = episodeId(path.join('Severance', 'Severance - S01E01.mkv'));
  assert.equal((await admin.call('PUT', `/api/items/${first}/progress`, { position: 3000, duration: 3000 })).status, 200);
  let home = (await admin.call('GET', '/api/home')).data;
  assert.deepEqual(home.newEpisodes, [], 'nothing has arrived since');

  // Later, episode 3 arrives (dated by the file, as scans do).
  await new Promise(resolve => setTimeout(resolve, 50));
  write(path.join(shows, 'Severance', 'Severance - S01E03.mkv'));
  server.app.libraries.scan();
  await server.app.libraries.idle();
  home = (await admin.call('GET', '/api/home')).data;
  assert.deepEqual(home.newEpisodes.map((show: { title: string; newEpisodes: number }) => [show.title, show.newEpisodes]), [['Severance', 1]]);
  assert.ok(!home.newEpisodes.some((show: { title: string }) => show.title === 'Fargo'), "a show the viewer hasn't started isn't there");

  // Watching the new one takes the show off the row.
  await admin.call('PUT', `/api/items/${episodeId(path.join('Severance', 'Severance - S01E03.mkv'))}/progress`, { position: 3000, duration: 3000 });
  home = (await admin.call('GET', '/api/home')).data;
  assert.deepEqual(home.newEpisodes, []);
});

test("audio and subtitles picked in one episode are the show's, not the viewer's general setting", async () => {
  const first = episodeId(path.join('Severance', 'Severance - S01E01.mkv'));
  const second = episodeId(path.join('Severance', 'Severance - S01E02.mkv'));
  assert.equal((await admin.call('GET', `/api/items/${second}`)).data.showTracks, null, 'no choice yet');
  assert.deepEqual((await admin.call('PUT', `/api/items/${first}/tracks`, { audioLanguage: 'ja' })).data, { audioLanguage: 'ja', subtitleLanguage: null });
  assert.deepEqual((await admin.call('PUT', `/api/items/${first}/tracks`, { subtitleLanguage: '' })).data, { audioLanguage: 'ja', subtitleLanguage: '' }, 'subtitles off, audio kept');
  assert.deepEqual((await admin.call('GET', `/api/items/${second}`)).data.showTracks, { audioLanguage: 'ja', subtitleLanguage: '' });
  const fargo = episodeId(path.join('Fargo', 'Fargo - S01E01.mkv'));
  assert.equal((await admin.call('GET', `/api/items/${fargo}`)).data.showTracks, null, 'other shows are unaffected');
  assert.equal((await admin.call('PUT', `/api/items/${first}/tracks`, { audioLanguage: 'Japanese!' })).status, 400);
});
