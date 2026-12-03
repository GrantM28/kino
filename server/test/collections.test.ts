/**
 * Movies in the same film series form a collection: shown on each movie's
 * page and listed on their own, oldest first. A collection needs two movies
 * the viewer may see, so parental limits can hide one. Stand-in services only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { collectionName } from '../src/providers/types.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;

const FILMS: Record<string, { id: string; year: number; rating: string; series?: string }> = {
  'The Matrix': { id: 'Q11', year: 1999, rating: 'Q90' },
  'The Matrix Reloaded': { id: 'Q12', year: 2003, rating: 'Q91' },
  'Arrival': { id: 'Q13', year: 2016, rating: 'Q91' },
};
FILMS['The Matrix']!.series = 'Q100';
FILMS['The Matrix Reloaded']!.series = 'Q100';
// Arrival is also filed under a list article, which is not a collection.
FILMS.Arrival!.series = 'Q200';
const LABELS: Record<string, string> = { Q90: 'R', Q91: 'PG-13', Q100: 'The Matrix film series', Q200: 'list of science fiction films' };
const TYPES: Record<string, string> = { Q100: 'Q24856', Q200: 'Q13406463' };

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'www.wikidata.org' && url.searchParams.get('action') === 'wbsearchentities') {
      const film = FILMS[url.searchParams.get('search') ?? ''];
      const title = url.searchParams.get('search');
      return Response.json({ search: film ? [{ id: film.id, label: title, description: `${film.year} film` }] : [] });
    }
    if (url.hostname === 'www.wikidata.org' && url.searchParams.get('action') === 'wbgetentities') {
      const ids = (url.searchParams.get('ids') ?? '').split('|');
      return Response.json({ entities: Object.fromEntries(ids.filter(id => LABELS[id]).map(id => [id, { labels: { en: { value: LABELS[id] } } }])) });
    }
    const entity = /^\/wiki\/Special:EntityData\/(Q\d+)\.json$/.exec(url.pathname)?.[1];
    if (url.hostname === 'www.wikidata.org' && entity) {
      const [title, film] = Object.entries(FILMS).find(([, value]) => value.id === entity)!;
      return Response.json({ entities: { [entity]: {
        labels: { en: { value: title } },
        claims: {
          P577: [{ mainsnak: { datavalue: { value: { time: `+${film.year}-03-31T00:00:00Z` } } } }],
          P1657: [{ mainsnak: { datavalue: { value: { id: film.rating } } } }],
          // The Matrix films list the list article first, as Wikidata often does.
          ...(film.series ? { P179: [...(film.series === 'Q100' ? [{ mainsnak: { datavalue: { value: { id: 'Q200' } } } }] : []), { mainsnak: { datavalue: { value: { id: film.series } } } }] } : {}),
        },
      } } });
    }
    if (url.hostname === 'query.wikidata.org') {
      const query = url.searchParams.get('query') ?? '';
      if (!query.includes('wdt:P31')) return Response.json({ results: { bindings: [] } });
      const asked = Object.keys(TYPES).filter(id => query.includes(`wd:${id} `) || query.includes(`wd:${id}}`));
      return Response.json({ results: { bindings: asked.map(id => ({ s: { value: `http://www.wikidata.org/entity/${id}` }, t: { value: `http://www.wikidata.org/entity/${TYPES[id]}` } })) } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
const ids: Record<string, number> = {};

before(async () => {
  server = await startServer({ METADATA_SOURCES: 'wikidata' });
  const movies = path.join(server.root, 'movies');
  // Added newest first, so the collection's order comes from the years, not the scan.
  for (const [title, film] of Object.entries(FILMS).reverse()) {
    fs.mkdirSync(path.join(movies, `${title} (${film.year})`), { recursive: true });
    fs.writeFileSync(path.join(movies, `${title} (${film.year})`, `${title} (${film.year}).mkv`), 'x');
  }
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
  for (const title of Object.keys(FILMS)) ids[title] = (await admin.call('GET', `/api/search?q=${encodeURIComponent(title)}`)).data.find((item: { title: string }) => item.title === title).id;
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('series names read the same whichever source named them', () => {
  assert.equal(collectionName('The Matrix film series'), 'The Matrix');
  assert.equal(collectionName('The Matrix Collection'), 'The Matrix');
  assert.equal(collectionName('Toy Story (franchise)'), 'Toy Story');
  assert.equal(collectionName('Alien'), 'Alien');
  assert.equal(collectionName(' Collection'), null);
});

test('a movie page shows its collection in release order', async () => {
  const detail = (await admin.call('GET', `/api/items/${ids['The Matrix Reloaded']}`)).data;
  assert.equal(detail.collection.name, 'The Matrix');
  assert.deepEqual(detail.collection.items.map((item: { title: string }) => item.title), ['The Matrix', 'The Matrix Reloaded']);
  assert.equal((await admin.call('GET', `/api/items/${ids.Arrival}`)).data.collection, null, 'a movie outside any series has none');
});

test('collections are listed and open on their own', async () => {
  const list = (await admin.call('GET', '/api/collections')).data as { id: number; name: string; items: unknown[] }[];
  assert.deepEqual(list.map(collection => [collection.name, collection.items.length]), [['The Matrix', 2]]);
  const one = await admin.call('GET', `/api/collections/${list[0]!.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.data.name, 'The Matrix');
  assert.equal((await admin.call('GET', '/api/collections/9999')).status, 404);
  assert.equal((await server.client().call('GET', '/api/collections')).status, 401);
});

test('parental limits apply: one visible movie is not a collection', async () => {
  const list = (await admin.call('GET', '/api/collections')).data as { id: number }[];
  const kidId = (await admin.call('POST', '/api/users', { username: 'teen', password: 'a long viewing pass' })).data.id;
  await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'PG-13' });
  const teen = server.client();
  await teen.call('POST', '/api/login', { username: 'teen', password: 'a long viewing pass' });
  assert.deepEqual((await teen.call('GET', '/api/collections')).data, []);
  assert.equal((await teen.call('GET', `/api/collections/${list[0]!.id}`)).status, 404);
  assert.equal((await teen.call('GET', `/api/items/${ids['The Matrix Reloaded']}`)).data.collection, null);
});

test('a movie that leaves its series leaves the collection, and empty collections go', async () => {
  // Re-matched by hand to a film with no series: the collection drops to one movie and disappears.
  const result = await admin.call('POST', `/api/items/${ids['The Matrix']}/match`, { source: 'wikidata', id: 'Q13' });
  assert.equal(result.status, 200);
  await server.app.libraries.idle();
  assert.deepEqual((await admin.call('GET', '/api/collections')).data, []);
  const remaining = server.app.context.db.prepare('SELECT COUNT(*) AS count FROM collections').get() as { count: number };
  assert.equal(remaining.count, 1, 'Reloaded still belongs to it, so the row stays until no movie does');
});

test('large Wikipedia images are fetched as standard-size thumbnails, small ones as they are', async () => {
  const { articleImage } = await import('../src/providers/wikidata.ts');
  const big = {
    originalimage: { source: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Poster.jpg', width: 4000 },
    thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Poster.jpg/330px-Poster.jpg', width: 330 },
  };
  assert.equal(articleImage(big, 960), 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Poster.jpg/960px-Poster.jpg');
  assert.equal(articleImage({ ...big, originalimage: { ...big.originalimage, width: 640 } }, 960), big.originalimage.source);
  assert.equal(articleImage({ originalimage: { source: big.originalimage.source } }, 500), big.originalimage.source, 'no thumbnail: the original');
  assert.equal(articleImage({}, 500), null);
});
