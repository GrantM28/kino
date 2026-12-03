/**
 * Library and age-rating restrictions hold on every path a restricted user
 * could use to reach a hidden title: lists, search, genres, home rows,
 * details, streams, playback, subtitles, artwork, and progress.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_JPEG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
// Stand-in TMDB: each title's rating comes from the search query.
const TITLES: Record<string, { id: number; rating: string; genre: string }> = {
  'Grown Up Film': { id: 1, rating: 'R', genre: 'Thriller' },
  'Family Film': { id: 2, rating: 'G', genre: 'Family' },
  'Cartoon Movie': { id: 3, rating: 'PG', genre: 'Animation' },
};

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.themoviedb.org') {
      if (url.pathname === '/3/search/movie') {
        const title = TITLES[url.searchParams.get('query') ?? ''];
        return Response.json({ results: title ? [{ id: title.id, title: url.searchParams.get('query') }] : [] });
      }
      const id = Number(/\/3\/movie\/(\d+)/.exec(url.pathname)?.[1]);
      const [name, title] = Object.entries(TITLES).find(([, value]) => value.id === id)!;
      return Response.json({
        id, title: name, poster_path: '/p.jpg', genres: [{ name: title.genre }], credits: { cast: [] },
        release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: title.rating }] }] },
      });
    }
    if (url.hostname === 'image.tmdb.org') return new Response(TEST_JPEG, { headers: { 'content-type': 'image/jpeg' } });
    return realFetch(input, init);
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
let kid: Client;
let ids: Record<string, number> = {};
let kidId = 0;
let librariesByName: Record<string, number> = {};

before(async () => {
  server = await startServer({ TMDB_API_KEY: 'test-key', METADATA_SOURCES: 'tmdb', ...ARTWORK_ENV });
  const write = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
  };
  const movies = path.join(server.root, 'media', 'movies');
  const kids = path.join(server.root, 'media', 'kids');
  write(path.join(movies, 'Grown Up Film (2020)', 'Grown Up Film (2020).mp4'));
  write(path.join(movies, 'Grown Up Film (2020)', 'Grown Up Film (2020).en.srt'));
  write(path.join(movies, 'Family Film (2019)', 'Family Film (2019).mp4'));
  write(path.join(movies, 'Unknown Thing (2018)', 'Unknown Thing (2018).mp4'));
  write(path.join(kids, 'Cartoon Movie (2021)', 'Cartoon Movie (2021).mp4'));

  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'parent', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  for (const [name, folder] of [['Movies', movies], ['Kids', kids]] as const) {
    librariesByName[name] = (await admin.call('POST', '/api/libraries', { name, kind: 'movies', path: folder })).data.id;
    await server.app.libraries.idle();
  }
  for (const item of (await admin.call('GET', `/api/libraries/${librariesByName.Movies}/items`)).data.concat((await admin.call('GET', `/api/libraries/${librariesByName.Kids}/items`)).data)) {
    ids[item.title] = item.id;
  }
  kidId = (await admin.call('POST', '/api/users', { username: 'kiddo', password: 'a long kid password' })).data.id;
  kid = server.client();
  await kid.call('POST', '/api/login', { username: 'kiddo', password: 'a long kid password' });
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

const titles = (items: { title: string }[]) => items.map(item => item.title).sort();

test('with no restrictions a member sees everything', async () => {
  assert.deepEqual(titles((await kid.call('GET', '/api/search?q=i')).data), ['Cartoon Movie', 'Family Film', 'Grown Up Film', 'Unknown Thing']);
});

test('only an admin can set restrictions, and only to known values', async () => {
  assert.equal((await kid.call('PATCH', `/api/users/${kidId}`, { maxRating: null })).status, 403);
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'X' })).status, 400);
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { libraries: [999] })).status, 400);
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { libraries: 'all' })).status, 400);
});

test('a rating limit hides higher-rated and unrated titles everywhere', async () => {
  const set = await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'PG' });
  assert.equal(set.status, 200);
  assert.equal(set.data.maxRating, 'PG');

  assert.deepEqual(titles((await kid.call('GET', '/api/search?q=i')).data), ['Cartoon Movie', 'Family Film']);
  assert.deepEqual(titles((await kid.call('GET', `/api/libraries/${librariesByName.Movies}/items`)).data), ['Family Film']);
  const home = (await kid.call('GET', '/api/home')).data;
  assert.deepEqual(titles(home.recentMovies), ['Cartoon Movie', 'Family Film']);
  assert.deepEqual(home.genres.map((genre: { name: string }) => genre.name).sort(), ['Animation', 'Family']);
  assert.equal((await kid.call('GET', '/api/browse?genre=Thriller')).data.length, 0);

  const hidden = ids['Grown Up Film']!;
  const detail = (await admin.call('GET', `/api/items/${hidden}`)).data;
  const checks: [string, string, unknown?][] = [
    ['GET', `/api/items/${hidden}`],
    ['GET', `/api/items/${hidden}/stream`],
    ['POST', `/api/items/${hidden}/playback`, { capabilities: {}, quality: 'auto' }],
    ['PUT', `/api/items/${hidden}/progress`, { position: 10, duration: 100 }],
    ['PUT', `/api/items/${hidden}/watched`, { watched: true }],
    ['PUT', `/api/items/${hidden}/list`, { inList: true }],
    ['GET', detail.subtitles[0].url],
    ['GET', `/api/items/${ids['Unknown Thing']}`],
  ];
  // Artwork is saved only where ffmpeg can re-encode it.
  if (hasFfmpeg) checks.push(['GET', detail.item.poster]);
  for (const [method, url, body] of checks) assert.equal((await kid.call(method, url, body)).status, 404, `${method} ${url}`);
  // The parent still sees everything.
  assert.equal((await admin.call('GET', `/api/items/${hidden}/stream`)).status, 200);
});

test('a library limit hides other libraries, combined with the rating limit', async () => {
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { libraries: [librariesByName.Kids] })).status, 200);
  assert.deepEqual((await kid.call('GET', '/api/libraries')).data.map((library: { name: string }) => library.name), ['Kids']);
  assert.equal((await kid.call('GET', `/api/libraries/${librariesByName.Movies}/items`)).status, 404);
  assert.deepEqual(titles((await kid.call('GET', '/api/search?q=i')).data), ['Cartoon Movie']);
  assert.equal((await kid.call('GET', `/api/items/${ids['Family Film']}`)).status, 404);
  assert.equal((await kid.call('GET', `/api/items/${ids['Cartoon Movie']}/stream`)).status, 200);
});

test('lifting the limits restores access, and the change is logged', async () => {
  await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: null, libraries: null });
  assert.equal((await kid.call('GET', '/api/search?q=i')).data.length, 4);
  const events = (await admin.call('GET', '/api/admin/events')).data as { type: string; detail: string }[];
  assert.ok(events.some(event => event.type === 'user_access_changed' && event.detail.includes('up to PG')));
});

test('admins are never restricted', async () => {
  const self = ((await admin.call('GET', '/api/users')).data as { id: number; username: string }[]).find(user => user.username === 'parent')!;
  await admin.call('PATCH', `/api/users/${self.id}`, { maxRating: 'G' });
  assert.equal((await admin.call('GET', '/api/search?q=i')).data.length, 4);
});
