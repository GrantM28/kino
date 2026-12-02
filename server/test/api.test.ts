/**
 * Drives a real server over HTTP against a temporary library of small fake
 * video files: setup, sign-in, scanning, browsing, streaming with ranges,
 * progress, and the cross-site protections.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type App, createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-test-'));
const movies = path.join(root, 'movies');
const shows = path.join(root, 'shows');
let app: App;
let base = '';
let cookie = '';

function write(file: string, bytes = 1000): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 7));
}

async function api(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: any; res: Response }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined || !['GET', 'HEAD'].includes(method) ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0]!;
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: res.status, data, res };
}

before(async () => {
  write(path.join(movies, 'The Matrix (1999)', 'The Matrix (1999).mp4'), 5000);
  write(path.join(movies, 'Arrival.2016.1080p.WEB-DL.mkv'));
  fs.writeFileSync(path.join(movies, 'The Matrix (1999)', 'The Matrix (1999).en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nWake up, Neo.\n');
  write(path.join(movies, 'Arrival.2016.1080p.WEB-DL-sample.mkv'));
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E01 - Good News About Hell.mp4'));
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E02 - Half Loop.mp4'));
  write(path.join(shows, 'Severance (2022)', 'Season 02', 'Severance - S02E01.mp4'));
  write(path.join(shows, 'loose-file.mp4'));
  const config = { ...loadConfig({ DATA_DIR: path.join(root, 'data'), WEB_DIR: path.join(root, 'web'), SCAN_INTERVAL_MINUTES: '0', FFPROBE_PATH: 'kino-no-ffprobe', FFMPEG_PATH: 'kino-no-ffmpeg', LIBRARY_ROOTS: root, METADATA_SOURCES: 'none' }) };
  app = createApp(config);
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('first run asks for setup, and setup creates a signed-in admin once', async () => {
  assert.equal((await api('GET', '/api/status')).data.needsSetup, true);
  assert.equal((await api('GET', '/api/home')).status, 401);
  const setupCode = app.context.setupCode!;
  assert.equal((await api('POST', '/api/setup', { username: 'grant', password: 'correct horse', setupCode: 'AAAA-BBBB-CCCC' })).status, 403);
  const created = await api('POST', '/api/setup', { username: 'grant', password: 'correct horse', setupCode });
  assert.equal(created.status, 201);
  assert.equal(created.data.user.isAdmin, true);
  const status = await api('GET', '/api/status');
  assert.equal(status.data.needsSetup, false);
  assert.equal(status.data.user.username, 'grant');
  assert.equal((await api('POST', '/api/setup', { username: 'other', password: 'something else', setupCode })).status, 409);
});

test('a wrong password is refused and the right one signs in', async () => {
  const saved = cookie;
  cookie = '';
  assert.equal((await api('POST', '/api/login', { username: 'grant', password: 'wrong password' })).status, 401);
  assert.equal((await api('POST', '/api/login', { username: 'grant', password: 'correct horse' })).status, 200);
  assert.notEqual(cookie, saved);
});

test('cross-site and non-JSON writes are rejected', async () => {
  assert.equal((await api('POST', '/api/logout', undefined, { origin: 'https://evil.example' })).status, 403);
  const form = await fetch(base + '/api/libraries', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
  assert.equal(form.status, 415);
});

test('adding libraries scans movies and shows from their folders', async () => {
  assert.equal((await api('POST', '/api/libraries', { name: 'Missing', kind: 'movies', path: path.join(root, 'nope') })).status, 400);
  const outside = await api('POST', '/api/libraries', { name: 'Outside', kind: 'movies', path: os.homedir() });
  assert.equal(outside.status, 400);
  assert.match(outside.data.error, /LIBRARY_ROOTS/);
  assert.equal((await api('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies })).status, 201);
  assert.equal((await api('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows })).status, 201);
  await app.libraries.idle();
  const list = (await api('GET', '/api/libraries')).data;
  const movieLibrary = list.find((library: any) => library.kind === 'movies');
  const showLibrary = list.find((library: any) => library.kind === 'shows');

  const movieItems = (await api('GET', `/api/libraries/${movieLibrary.id}/items`)).data;
  assert.deepEqual(movieItems.map((item: any) => [item.title, item.year, item.playable]), [['Arrival', 2016, 'maybe'], ['The Matrix', 1999, 'direct']]);

  const showItems = (await api('GET', `/api/libraries/${showLibrary.id}/items`)).data;
  assert.equal(showItems.length, 1);
  assert.equal(showItems[0].title, 'Severance');
  assert.equal(showItems[0].episodeCount, 3);
  assert.equal(showLibrary.lastResult.skipped.length, 1);

  const detail = (await api('GET', `/api/items/${showItems[0].id}`)).data;
  assert.deepEqual(detail.episodes.map((e: any) => [e.season, e.episode, e.title]), [[1, 1, 'Good News About Hell'], [1, 2, 'Half Loop'], [2, 1, 'Episode 1']]);
});

test('video streams honor byte ranges for seeking', async () => {
  const matrix = (await api('GET', '/api/search?q=matrix')).data[0];
  const whole = await fetch(`${base}/api/items/${matrix.id}/stream`, { headers: { cookie } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal((await whole.arrayBuffer()).byteLength, 5000);
  const part = await fetch(`${base}/api/items/${matrix.id}/stream`, { headers: { cookie, range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/5000');
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  const beyond = await fetch(`${base}/api/items/${matrix.id}/stream`, { headers: { cookie, range: 'bytes=9000-' } });
  assert.equal(beyond.status, 416);
  const signedOut = await fetch(`${base}/api/items/${matrix.id}/stream`);
  assert.equal(signedOut.status, 401);
});

test('progress feeds continue watching, and finishing an episode offers the next one', async () => {
  const matrix = (await api('GET', '/api/search?q=matrix')).data[0];
  assert.equal((await api('PUT', `/api/items/${matrix.id}/progress`, { position: 600, duration: 8160 })).status, 200);
  const show = (await api('GET', '/api/search?q=severance')).data[0];
  const [first] = (await api('GET', `/api/items/${show.id}`)).data.episodes;
  await api('PUT', `/api/items/${first.id}/progress`, { position: 3200, duration: 3300 });

  const home = (await api('GET', '/api/home')).data;
  assert.deepEqual(home.continueWatching.map((item: any) => item.title), ['The Matrix', 'Half Loop']);
  assert.equal(home.continueWatching[0].progress.position, 600);
  assert.equal((await api('GET', `/api/items/${first.id}`)).data.item.progress.watched, true);
});

test('marking a show watched marks every episode', async () => {
  const show = (await api('GET', '/api/search?q=severance')).data[0];
  await api('PUT', `/api/items/${show.id}/watched`, { watched: true });
  assert.equal((await api('GET', `/api/items/${show.id}`)).data.item.unwatched, 0);
  await api('PUT', `/api/items/${show.id}/watched`, { watched: false });
  assert.equal((await api('GET', `/api/items/${show.id}`)).data.item.unwatched, 3);
});

test('a rescan drops files that were deleted', async () => {
  fs.rmSync(path.join(movies, 'Arrival.2016.1080p.WEB-DL.mkv'));
  const library = (await api('GET', '/api/libraries')).data.find((l: any) => l.kind === 'movies');
  assert.equal((await api('POST', `/api/libraries/${library.id}/scan`)).status, 202);
  await app.libraries.idle();
  assert.deepEqual((await api('GET', `/api/libraries/${library.id}/items`)).data.map((item: any) => item.title), ['The Matrix']);
});

test('only admins manage users, and new users have their own progress', async () => {
  assert.equal((await api('POST', '/api/users', { username: 'guest', password: 'movie night 42' })).status, 201);
  const adminCookie = cookie;
  cookie = '';
  await api('POST', '/api/login', { username: 'guest', password: 'movie night 42' });
  assert.equal((await api('GET', '/api/users')).status, 403);
  assert.equal((await api('GET', '/api/home')).data.continueWatching.length, 0);
  cookie = adminCookie;
});

test('sidecar subtitles are listed with the movie and served as WebVTT', async () => {
  const matrix = (await api('GET', '/api/search?q=matrix')).data[0];
  const detail = (await api('GET', `/api/items/${matrix.id}`)).data;
  assert.equal(detail.subtitles.length, 1);
  assert.equal(detail.subtitles[0].label, 'English');
  const vtt = await fetch(base + detail.subtitles[0].url, { headers: { cookie } });
  assert.equal(vtt.headers.get('content-type'), 'text/vtt; charset=utf-8');
  assert.equal(await vtt.text(), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nWake up, Neo.\n');
});

test('image names cannot escape the artwork folder', async () => {
  assert.equal((await api('GET', '/api/images/..%2Fkino.db')).status, 404);
});
