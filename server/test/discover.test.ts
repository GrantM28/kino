/** A library's Discover rows: TMDB charts matched to the titles you have, and rows from the library itself. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const chartRequests: string[] = [];

const entry = (id: number, title: string, year: number, original?: string) => ({ id, title, original_title: original ?? title, release_date: `${year}-06-01` });
const CHARTS: Record<string, object[]> = {
  '/3/trending/movie/week': [entry(1, 'Dune', 2021), entry(2, 'Arrival', 2016), entry(3, 'Not In The Library', 2024), entry(4, 'Heat', 1995), entry(5, 'Coco', 2017)],
  '/3/movie/popular': [entry(1, 'Dune', 2021), entry(6, 'Up', 2009)],
  // Amélie by its original title, Alien by id alone, Her a year off, Heat watched already.
  '/3/movie/top_rated': [entry(7, 'Amélie', 2001, "Le Fabuleux Destin d'Amélie Poulain"), entry(4, 'Heat', 1995), entry(348, 'Alien: The Director’s Cut', 1979), entry(6, 'Up', 2009), entry(9, 'Her', 2014)],
};

let server: TestServer;
let admin: Client;
let library: number;

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.themoviedb.org') {
      const chart = CHARTS[url.pathname];
      if (chart) {
        chartRequests.push(url.pathname);
        return Response.json({ results: chart, total_pages: 1 });
      }
      // Lookups find nothing, so titles keep their folder names and charts match by title.
      return Response.json({ results: [] });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  server = await startServer({ TMDB_API_KEY: 'test-key', METADATA_SOURCES: 'tmdb' });
  const media = path.join(server.root, 'movies');
  for (const name of ['Heat (1995)', 'Alien (1979)', 'Arrival (2016)', 'Dune (2021)', "Le Fabuleux Destin d'Amelie Poulain (2001)", 'Up (2009)', 'Coco (2017)', 'Her (2013)']) {
    fs.mkdirSync(path.join(media, name), { recursive: true });
    fs.writeFileSync(path.join(media, name, `${name}.mp4`), 'x');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  library = (await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: media })).data.id;
  await server.app.libraries.idle();
  const db = server.app.context.db;
  db.prepare("UPDATE items SET tmdb_id = 348 WHERE title = 'Alien'").run();
  db.prepare(`UPDATE items SET genres = '["Drama"]' WHERE title IN ('Heat', 'Arrival', 'Her', 'Up')`).run();
  const heat = (db.prepare("SELECT id FROM items WHERE title = 'Heat'").get() as { id: number }).id;
  await admin.call('PUT', `/api/items/${heat}/progress`, { position: 5990, duration: 6000 });
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

const titles = (rows: { id: string; items: { title: string }[] }[], id: string) => rows.find(row => row.id === id)?.items.map(item => item.title);

test('the first visit leaves out chart rows while the charts are fetched, then shows them', async () => {
  let { status, data } = await admin.call('GET', `/api/libraries/${library}/discover`);
  assert.equal(status, 200);
  assert.equal(data.chartsPending, true);
  assert.equal(titles(data.rows, 'trending'), undefined);
  assert.deepEqual(titles(data.rows, 'new')?.slice(0, 3), ['Dune', 'Coco', 'Arrival']);

  await server.app.context.charts.settled();
  ({ data } = await admin.call('GET', `/api/libraries/${library}/discover`));
  assert.equal(data.chartsPending, false);
  // In the chart's order; a title not in the library is skipped.
  assert.deepEqual(titles(data.rows, 'trending'), ['Dune', 'Arrival', 'Heat', 'Coco']);
  assert.equal(data.rows.find((row: { id: string }) => row.id === 'trending').note, 'TMDB');
  // Two matches aren't worth a row.
  assert.equal(titles(data.rows, 'popular'), undefined);
});

test('must watch matches by original title, TMDB id and a year off by one, and skips what you have seen', async () => {
  const { data } = await admin.call('GET', `/api/libraries/${library}/discover`);
  assert.deepEqual(titles(data.rows, 'mustWatch'), ["Le Fabuleux Destin d'Amelie Poulain", 'Alien', 'Up', 'Her']);
});

test('the library\'s own rows: recently added, a daily pick of unwatched titles, and genres', async () => {
  const { data } = await admin.call('GET', `/api/libraries/${library}/discover`);
  assert.equal(titles(data.rows, 'recent')?.length, 8);
  assert.ok(!titles(data.rows, 'pick')?.includes('Heat'));
  assert.deepEqual(titles(data.rows, 'genre:Drama')?.sort(), ['Arrival', 'Heat', 'Her', 'Up']);
});

test('charts are fetched once and kept', async () => {
  await admin.call('GET', `/api/libraries/${library}/discover`);
  await server.app.context.charts.settled();
  assert.deepEqual([...chartRequests].sort(), ['/3/movie/popular', '/3/movie/top_rated', '/3/trending/movie/week']);
});

test('a library you can\'t see is not found', async () => {
  assert.equal((await admin.call('GET', '/api/libraries/9999/discover')).status, 404);
});

test('recommended for you: unseen titles in the genres you watch', async () => {
  server.app.context.db.prepare(`UPDATE items SET genres = '["Animation","Drama"]' WHERE title = 'Coco'`).run();
  const { data } = await admin.call('GET', `/api/libraries/${library}/discover`);
  const row = data.rows.find((entry: { id: string }) => entry.id === 'forYou');
  assert.deepEqual(row.items.map((item: { title: string }) => item.title).sort(), ['Arrival', 'Coco', 'Her', 'Up']);
  assert.equal(row.note, 'Because you like Drama');
});

test('a TV library has Discover too, with shows that just got an episode first', async () => {
  const tv = path.join(server.root, 'tv');
  for (const show of ['Fargo', 'Severance', 'Shogun', 'Andor']) {
    fs.mkdirSync(path.join(tv, show, 'Season 01'), { recursive: true });
    fs.writeFileSync(path.join(tv, show, 'Season 01', `${show} - S01E01.mkv`), 'x');
  }
  const shows = (await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: tv })).data.id;
  await server.app.libraries.idle();
  const db = server.app.context.db;
  // Fargo was added first, but its newest episode arrived last.
  db.prepare("UPDATE items SET added_at = 1000 WHERE library_id = ? AND kind = 'episode'").run(shows);
  db.prepare("UPDATE items SET added_at = 9000 WHERE library_id = ? AND kind = 'episode' AND path LIKE '%Fargo%'").run(shows);
  const { status, data } = await admin.call('GET', `/api/libraries/${shows}/discover`);
  assert.equal(status, 200);
  const row = data.rows.find((entry: { id: string }) => entry.id === 'recent');
  assert.equal(row.title, 'New episodes');
  assert.equal(row.items[0].title, 'Fargo');
});
