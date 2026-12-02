/** More like this and Because you watched: ranked by shared genres, finished titles skipped, parental limits kept. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const TITLES: Record<string, { id: number; rating: string; genres: string[]; score: number }> = {
  'Star Journey': { id: 1, rating: 'PG', genres: ['Science Fiction', 'Drama'], score: 7 },
  'Moon Base': { id: 2, rating: 'PG', genres: ['Science Fiction', 'Drama'], score: 6 },
  'Space Fight': { id: 3, rating: 'R', genres: ['Science Fiction', 'Action'], score: 8 },
  'Office Laughs': { id: 4, rating: 'PG', genres: ['Comedy'], score: 9 },
  'Robot Pals': { id: 5, rating: 'G', genres: ['Science Fiction'], score: 5 },
};

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.themoviedb.org') {
      if (url.pathname === '/3/search/movie') {
        const query = url.searchParams.get('query') ?? '';
        const title = TITLES[query];
        return Response.json({ results: title ? [{ id: title.id, title: query }] : [] });
      }
      const id = Number(/\/3\/movie\/(\d+)/.exec(url.pathname)?.[1]);
      const [name, title] = Object.entries(TITLES).find(([, value]) => value.id === id)!;
      return Response.json({
        id, title: name, vote_average: title.score, genres: title.genres.map(genre => ({ name: genre })), credits: { cast: [] },
        release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: title.rating }] }] },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
const ids: Record<string, number> = {};

before(async () => {
  server = await startServer({ TMDB_API_KEY: 'k', METADATA_SOURCES: 'tmdb' });
  const movies = path.join(server.root, 'movies');
  for (const title of Object.keys(TITLES)) {
    fs.mkdirSync(path.join(movies, title), { recursive: true });
    fs.writeFileSync(path.join(movies, title, `${title}.mp4`), 'x');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
  for (const item of (await admin.call('GET', '/api/libraries/1/items')).data) ids[item.title] = item.id;
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

const titles = (items: { title: string }[]) => items.map(item => item.title);

test('more like this ranks by shared genres and leaves out unrelated titles', async () => {
  const detail = (await admin.call('GET', `/api/items/${ids['Star Journey']}`)).data;
  assert.deepEqual(titles(detail.similar), ['Moon Base', 'Robot Pals', 'Space Fight']);
});

test('finished titles sink, and Because you watched skips them', async () => {
  await admin.call('PUT', `/api/items/${ids['Moon Base']}/watched`, { watched: true });
  await admin.call('PUT', `/api/items/${ids['Star Journey']}/progress`, { position: 600, duration: 6000 });
  assert.deepEqual(titles((await admin.call('GET', `/api/items/${ids['Star Journey']}`)).data.similar), ['Robot Pals', 'Space Fight', 'Moon Base']);
  const because = (await admin.call('GET', '/api/home')).data.because;
  assert.equal(because.basedOn.title, 'Star Journey');
  assert.deepEqual(titles(because.items), ['Robot Pals', 'Space Fight']);
});

test('recommendations never include titles above a user’s rating limit', async () => {
  const kidId = (await admin.call('POST', '/api/users', { username: 'kiddo', password: 'a long viewing pass' })).data.id;
  await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'PG' });
  const kid = server.client();
  await kid.call('POST', '/api/login', { username: 'kiddo', password: 'a long viewing pass' });
  assert.deepEqual(titles((await kid.call('GET', `/api/items/${ids['Star Journey']}`)).data.similar), ['Moon Base', 'Robot Pals']);
  assert.equal((await kid.call('GET', '/api/home')).data.because, null, 'nothing watched yet');
});
