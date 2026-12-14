/** Editing a title by hand: details and artwork that survive refreshes, the image picker, and favorites. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_PNG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
let server: TestServer;
let admin: Client;
let viewer: Client;
let movie: number;
let show: number;

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.tvmaze.com') {
      if (url.pathname === '/shows/7/images') {
        return Response.json([
          { type: 'poster', resolutions: { original: { url: 'https://static.tvmaze.com/p1.png', width: 680, height: 1000 }, medium: { url: 'https://static.tvmaze.com/p1-small.png' } } },
          { type: 'background', resolutions: { original: { url: 'https://static.tvmaze.com/b1.png', width: 1920, height: 1080 } } },
          { type: 'banner', resolutions: { original: { url: 'https://static.tvmaze.com/banner.png' } } },
        ]);
      }
      if (url.pathname.startsWith('/search/shows')) return Response.json([]);
      return Response.json(null, { status: 404 });
    }
    if (url.hostname === 'static.tvmaze.com') return new Response(TEST_PNG, { headers: { 'Content-Type': 'image/png' } });
    return realFetch(input, init);
  }) as typeof fetch;
  server = await startServer({ METADATA_SOURCES: 'tvmaze', ...ARTWORK_ENV });
  const movies = path.join(server.root, 'movies');
  fs.mkdirSync(path.join(movies, 'Heat (1995)'), { recursive: true });
  fs.writeFileSync(path.join(movies, 'Heat (1995)', 'Heat (1995).mkv'), 'x');
  const tv = path.join(server.root, 'tv');
  fs.mkdirSync(path.join(tv, 'Fargo', 'Season 01'), { recursive: true });
  fs.writeFileSync(path.join(tv, 'Fargo', 'Season 01', 'Fargo - S01E01.mkv'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: tv });
  await server.app.libraries.idle();
  const db = server.app.context.db;
  movie = (db.prepare("SELECT id FROM items WHERE title = 'Heat'").get() as { id: number }).id;
  show = (db.prepare("SELECT id FROM items WHERE kind = 'show'").get() as { id: number }).id;
  db.prepare("UPDATE items SET metadata_source = 'tvmaze', metadata_id = '7', match_locked = 1 WHERE id = ?").run(show);
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('edited details are saved, marked, and win over a refresh', async () => {
  const saved = await admin.call('PUT', `/api/items/${movie}/edit`, { title: 'Heat (Director’s Cut)', year: 1995, genres: ['Crime', ' Drama ', 'Crime'], rating: 8.34, overview: 'A heist.' });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.fields.title, 'Heat (Director’s Cut)');
  assert.deepEqual(saved.data.fields.genres, ['Crime', 'Drama']);
  assert.equal(saved.data.fields.rating, 8.3);
  assert.deepEqual(saved.data.edited.sort(), ['genres', 'overview', 'rating', 'title', 'year']);

  // Whatever a lookup writes, the edits are put back after it.
  server.app.context.db.prepare("UPDATE items SET title = 'Something Else', overview = NULL WHERE id = ?").run(movie);
  assert.equal((await admin.call('POST', `/api/items/${movie}/refresh`)).status, 200);
  const { data } = await admin.call('GET', `/api/items/${movie}`);
  assert.equal(data.item.title, 'Heat (Director’s Cut)');
  assert.equal(data.item.overview, 'A heist.');
});

test('bad values are refused with a reason', async () => {
  assert.equal((await admin.call('PUT', `/api/items/${movie}/edit`, { title: '' })).status, 400);
  assert.equal((await admin.call('PUT', `/api/items/${movie}/edit`, { year: 1500 })).status, 400);
  assert.equal((await admin.call('PUT', `/api/items/${movie}/edit`, { rating: 11 })).status, 400);
  const episode = (server.app.context.db.prepare("SELECT id FROM items WHERE kind = 'episode'").get() as { id: number }).id;
  assert.equal((await admin.call('PUT', `/api/items/${episode}/edit`, { genres: ['Drama'] })).status, 400, 'episodes have no genres of their own');
  assert.equal((await admin.call('PUT', `/api/items/${episode}/edit`, { title: 'The Crocodile’s Dilemma' })).status, 200);
});

test('reverting forgets the edited details', async () => {
  const { data } = await admin.call('DELETE', `/api/items/${movie}/edit`);
  assert.deepEqual(data.edited, []);
  assert.equal(data.fields.title, 'Heat', 'back to the name from the files, with no source to say otherwise');
  assert.equal(data.fields.overview, null);
});

test('only admins edit; a viewer can still favorite', async () => {
  assert.equal((await viewer.call('PUT', `/api/items/${movie}/edit`, { title: 'Mine' })).status, 403);
  assert.equal((await viewer.call('GET', `/api/items/${show}/images`)).status, 403);
  assert.equal((await viewer.call('PUT', `/api/items/${movie}/favorite`, { favorite: true })).status, 200);
  const home = await viewer.call('GET', '/api/home');
  assert.deepEqual(home.data.favorites.map((item: { id: number }) => item.id), [movie]);
  assert.equal((await viewer.call('GET', `/api/items/${movie}`)).data.item.favorite, true);
  assert.equal((await admin.call('GET', `/api/items/${movie}`)).data.item.favorite, false, 'favorites are per person');
  await viewer.call('PUT', `/api/items/${movie}/favorite`, { favorite: false });
  assert.deepEqual((await viewer.call('GET', '/api/home')).data.favorites, []);
});

test('the image picker lists what the source has, by type', async () => {
  const { status, data } = await admin.call('GET', `/api/items/${show}/images`);
  assert.equal(status, 200);
  assert.deepEqual(data.map((option: { type: string }) => option.type), ['poster', 'backdrop'], 'banners are not offered');
  assert.equal(data[0].preview, 'https://static.tvmaze.com/p1-small.png');
  assert.equal(data[0].source, 'TVmaze');
});

test('an image from anywhere but the trusted image hosts is refused', async () => {
  const { status } = await admin.call('PUT', `/api/items/${show}/images/poster`, { url: 'https://example.com/p.png' });
  assert.equal(status, 400);
  assert.equal((await admin.call('PUT', `/api/items/${show}/images/banner`, { url: 'https://static.tvmaze.com/p1.png' })).status, 404);
});

test('chosen, uploaded and removed artwork stays through a refresh, until reset', { skip: !hasFfmpeg && 'needs ffmpeg to store artwork' }, async () => {
  let { status, data } = await admin.call('PUT', `/api/items/${show}/images/poster`, { url: 'https://static.tvmaze.com/p1.png' });
  assert.equal(status, 200);
  assert.match(data.images.poster, /\/api\/images\/\d+-poster-chosen\.[0-9a-f]{12}\.png$/);
  assert.ok(data.edited.includes('poster'));
  assert.equal((await admin.call('GET', data.images.poster)).status, 200);

  ({ data } = await admin.call('PUT', `/api/items/${show}/images/logo`, { data: Buffer.from(TEST_PNG).toString('base64') }));
  assert.match(data.images.logo, /-logo-upload\./);
  assert.equal((await admin.call('PUT', `/api/items/${show}/images/logo`, { data: Buffer.from('not an image').toString('base64') })).status, 400);

  ({ data } = await admin.call('DELETE', `/api/items/${show}/images/backdrop`));
  assert.equal(data.images.backdrop, null);
  await admin.call('POST', `/api/items/${show}/refresh`);
  ({ data } = await admin.call('GET', `/api/items/${show}/edit`));
  assert.match(data.images.poster, /-poster-chosen\./);
  assert.match(data.images.logo, /-logo-upload\./);
  assert.equal(data.images.backdrop, null, 'removed stays removed');

  ({ data } = await admin.call('POST', `/api/items/${show}/images/logo/reset`));
  assert.ok(!data.edited.includes('logo'));
  assert.equal(data.images.logo, null);
});

test('fix match clears the corrections, since they were for the wrong title', async () => {
  await admin.call('PUT', `/api/items/${show}/edit`, { tagline: 'Wrong show' });
  await admin.call('POST', `/api/items/${show}/match`, { source: 'tvmaze', id: '7' });
  const { data } = await admin.call('GET', `/api/items/${show}/edit`);
  assert.deepEqual(data.edited, []);
});
