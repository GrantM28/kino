/**
 * Subtitles added from the player: checked to be subtitles, decoded like
 * sidecars, kept in the data folder (media folders may be read-only), kept
 * through rescans, and removable by an admin; files beside the video are not.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cleanPreferences } from '../src/preferences.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let viewer: Client;
let movie: number;
let library: number;
const SRT_1252 = Buffer.concat([Buffer.from('1\r\n00:00:01,000 --> 00:00:02,500\r\nCaf'), Buffer.from([0xe9]), Buffer.from(' ouvert\r\n\r\n')]);

before(async () => {
  server = await startServer();
  const folder = path.join(server.root, 'movies', 'Amelie (2001)');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Amelie (2001).mkv'), 'x');
  fs.writeFileSync(path.join(folder, 'Amelie (2001).fr.srt'), '1\n00:00:01,000 --> 00:00:02,000\nBonjour\n');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  library = (await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: path.join(server.root, 'movies') })).data.id;
  await server.app.libraries.idle();
  movie = (server.app.context.db.prepare("SELECT id FROM items WHERE kind = 'movie'").get() as { id: number }).id;
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(() => server.close());

const add = (client: Client, data: Buffer | string, fileName = 'Amelie.en.srt', itemId = movie) =>
  client.call('POST', `/api/items/${itemId}/subtitles`, { fileName, data: typeof data === 'string' ? data : data.toString('base64') });

test('an admin adds an SRT; it is decoded, labelled from its name, and served as WebVTT', async () => {
  const added = await add(admin, SRT_1252);
  assert.equal(added.status, 201);
  const track = (added.data.subtitles as { id: number; label: string; language: string; removable: boolean }[]).find(one => one.id === added.data.id)!;
  assert.deepEqual([track.label, track.language, track.removable], ['English · added', 'en', true]);
  const vtt = await admin.call('GET', `/api/subtitles/${track.id}.vtt`);
  assert.match(String(vtt.data), /^WEBVTT/);
  assert.match(String(vtt.data), /00:00:01\.000 --> 00:00:02\.500\nCafé ouvert/, 'Windows-1252 decoded, SRT times converted');
  assert.ok(fs.readdirSync(path.join(server.root, 'data', 'subtitles')).length === 1, 'kept in the data folder');
});

test('what is not subtitles, too large, or not from an admin is refused', async () => {
  assert.equal((await add(admin, Buffer.from('just some notes, no timings'))).status, 400);
  assert.equal((await add(admin, 'not base64!')).status, 400);
  assert.equal((await add(admin, Buffer.alloc(2 * 1024 * 1024 + 10, 'a'))).status, 400);
  assert.equal((await add(viewer, SRT_1252)).status, 403);
  const show = server.app.context.db.prepare('SELECT id FROM items WHERE id = ?').get(movie) as { id: number };
  assert.equal((await add(admin, SRT_1252, 'x.srt', show.id + 999)).status, 404);
});

test('added subtitles survive a rescan, and only they can be removed', async () => {
  await admin.call('POST', `/api/libraries/${library}/scan`);
  await server.app.libraries.idle();
  const tracks = (await admin.call('GET', `/api/items/${movie}`)).data.subtitles as { id: number | string; label: string; removable: boolean }[];
  const added = tracks.find(track => track.removable)!;
  const sidecar = tracks.find(track => track.label === 'French')!;
  assert.ok(added, 'still listed after the scan');
  assert.equal(sidecar.removable, false);
  assert.equal((await viewer.call('DELETE', `/api/subtitles/${added.id}`)).status, 403);
  assert.equal((await admin.call('DELETE', `/api/subtitles/${sidecar.id}`)).status, 404, 'a file beside the video is left alone');
  const removed = await admin.call('DELETE', `/api/subtitles/${added.id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual((removed.data.subtitles as { label: string }[]).map(track => track.label), ['French']);
  assert.deepEqual(fs.readdirSync(path.join(server.root, 'data', 'subtitles')), [], 'its file is deleted');
});

test('subtitle look preferences accept only the offered values', () => {
  const chosen = cleanPreferences({ subtitleSize: 'xlarge', subtitleColor: 'yellow', subtitleBackground: 'none', subtitlePosition: 'raised' });
  assert.deepEqual([chosen.subtitleSize, chosen.subtitleColor, chosen.subtitleBackground, chosen.subtitlePosition], ['xlarge', 'yellow', 'none', 'raised']);
  const junk = cleanPreferences({ subtitleColor: 'red; background: url(x)', subtitlePosition: 'top', subtitleSize: 'huge' });
  assert.deepEqual([junk.subtitleSize, junk.subtitleColor, junk.subtitlePosition], ['medium', 'white', 'bottom']);
});
