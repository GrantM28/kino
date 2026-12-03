/**
 * Cast members become people with photos and pages: birth date and place, a
 * Wikipedia bio (matched strictly for TVmaze people), titles in the library,
 * and other work. Pages and photos follow parental limits. Stand-in services only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_JPEG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const JPEG = { 'content-type': 'image/jpeg' };
const calls: string[] = [];

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    calls.push(url.hostname + url.pathname + url.search);
    if (url.hostname === 'api.tvmaze.com') {
      if (url.pathname === '/search/shows') return Response.json([{ show: { id: 10, name: 'Severance', premiered: '2022-02-18' } }]);
      if (url.pathname === '/shows/10') {
        return Response.json({
          id: 10, name: 'Severance', premiered: '2022-02-18', genres: ['Drama'], rating: { average: 8 },
          _embedded: {
            cast: [
              { person: { id: 501, name: 'Adam Scott', image: { medium: 'https://static.tvmaze.com/people/501.jpg' } }, character: { name: 'Mark Scout' } },
              { person: { id: 502, name: 'Zach Cherry', image: null }, character: { name: 'Dylan George' } },
            ],
            images: [],
          },
        });
      }
      if (url.pathname === '/shows/10/episodes') return Response.json([]);
      if (url.pathname === '/people/501') return Response.json({ id: 501, name: 'Adam Scott', birthday: '1973-04-03', country: { name: 'United States' }, image: { original: 'https://static.tvmaze.com/people/501-big.jpg' } });
      if (url.pathname === '/people/501/castcredits') return Response.json([{ _embedded: { show: { name: 'Severance', premiered: '2022-02-18' } } }, { _embedded: { show: { name: 'Parks and Recreation', premiered: '2009-04-09' } } }]);
      if (url.pathname === '/people/502') return Response.json({ id: 502, name: 'Zach Cherry', birthday: '1987-01-01', country: null, image: null });
      if (url.pathname === '/people/502/castcredits') return Response.json([]);
    }
    if (url.hostname === 'www.wikidata.org' && url.searchParams.get('action') === 'wbsearchentities') {
      const search = url.searchParams.get('search');
      if (search === 'Adam Scott') return Response.json({ search: [{ id: 'Q1', label: 'Adam Scott', description: 'Scottish footballer' }, { id: 'Q2', label: 'Adam Scott', description: 'American actor' }] });
      if (search === 'Zach Cherry') return Response.json({ search: [{ id: 'Q3', label: 'Zach Cherry', description: 'American actor' }] });
      return Response.json({ search: [] });
    }
    if (url.hostname === 'query.wikidata.org') {
      const query = url.searchParams.get('query') ?? '';
      // Birth dates for disambiguation: Q2 matches TVmaze's, Q3 doesn't.
      if (query.includes('wdt:P569')) return Response.json({ results: { bindings: [{ p: { value: 'http://www.wikidata.org/entity/Q2' }, born: { value: '1973-04-03T00:00:00Z' } }, { p: { value: 'http://www.wikidata.org/entity/Q3' }, born: { value: '1990-05-05T00:00:00Z' } }] } });
      return Response.json({ results: { bindings: [] } });
    }
    if (url.hostname === 'www.wikidata.org' && url.pathname === '/wiki/Special:EntityData/Q2.json') {
      return Response.json({ entities: { Q2: {
        labels: { en: { value: 'Adam Scott' } }, sitelinks: { enwiki: { title: 'Adam Scott (actor)' } },
        claims: { P569: [{ mainsnak: { datavalue: { value: { time: '+1973-04-03T00:00:00Z' } } } }], P19: [{ mainsnak: { datavalue: { value: { id: 'Q99' } } } }] },
      } } });
    }
    if (url.hostname === 'www.wikidata.org' && url.searchParams.get('action') === 'wbgetentities') return Response.json({ entities: { Q99: { labels: { en: { value: 'Santa Cruz' } } } } });
    if (url.hostname === 'en.wikipedia.org' && url.pathname.endsWith('/Adam_Scott_(actor)')) return Response.json({ extract: 'Adam Scott is an American actor and comedian.' });
    if (url.hostname === 'static.tvmaze.com') return new Response(TEST_JPEG, { headers: JPEG });
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
let showId = 0;

before(async () => {
  server = await startServer({ METADATA_SOURCES: 'tvmaze', ...ARTWORK_ENV });
  const shows = path.join(server.root, 'tv');
  fs.mkdirSync(path.join(shows, 'Severance (2022)'), { recursive: true });
  fs.writeFileSync(path.join(shows, 'Severance (2022)', 'Severance - S01E01.mkv'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
  showId = (await admin.call('GET', '/api/search?q=severance')).data[0].id;
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('the cast links to people, with photos where the source has one', async () => {
  const cast = (await admin.call('GET', `/api/items/${showId}`)).data.cast as { id: number; name: string; photo: string | null }[];
  // Photos are saved only where ffmpeg can re-encode them.
  assert.deepEqual(cast.map(member => [member.name, !!member.photo]), [['Adam Scott', hasFfmpeg], ['Zach Cherry', false]]);
  if (!hasFfmpeg) return;
  const photo = await fetch(server.base + cast[0]!.photo!, { headers: { cookie: admin.cookie } });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.match(cast[0]!.photo!, /\/photo\?v=[0-9a-f]{12}$/, 'the URL changes when the photo does');
  assert.equal(photo.headers.get('cache-control'), 'private, max-age=31536000, immutable');
});

test('a person page has birth details, a Wikipedia bio matched by birth date, the library and other work', async () => {
  const cast = (await admin.call('GET', `/api/items/${showId}`)).data.cast as { id: number }[];
  const person = (await admin.call('GET', `/api/people/${cast[0]!.id}`)).data;
  assert.equal(person.name, 'Adam Scott');
  assert.equal(person.birthDate, '1973-04-03');
  assert.equal(person.birthplace, 'Santa Cruz', 'the town from Wikidata beats TVmaze’s country');
  assert.equal(person.bio, 'Adam Scott is an American actor and comedian.');
  assert.equal(person.bioSource, 'Wikipedia');
  assert.deepEqual(person.inLibrary.map((item: { title: string; character: string }) => [item.title, item.character]), [['Severance', 'Mark Scout']]);
  assert.deepEqual(person.knownFor.map((work: { title: string }) => work.title), ['Parks and Recreation'], 'titles already in the library are not repeated');
  assert.ok(!calls.some(call => call.includes('EntityData/Q1')), 'the footballer with the same name was never used');
});

test('no bio is shown when Wikidata’s birth date disagrees', async () => {
  const cast = (await admin.call('GET', `/api/items/${showId}`)).data.cast as { id: number }[];
  const person = (await admin.call('GET', `/api/people/${cast[1]!.id}`)).data;
  assert.equal(person.name, 'Zach Cherry');
  assert.equal(person.bio, null);
});

test('people are only visible through titles the viewer may see', async () => {
  const cast = (await admin.call('GET', `/api/items/${showId}`)).data.cast as { id: number; photo: string }[];
  const kidId = (await admin.call('POST', '/api/users', { username: 'kiddo', password: 'a long viewing pass' })).data.id;
  // TVmaze has no age ratings, so a rating-limited user can't see the show or its cast.
  await admin.call('PATCH', `/api/users/${kidId}`, { maxRating: 'PG' });
  const kid = server.client();
  await kid.call('POST', '/api/login', { username: 'kiddo', password: 'a long viewing pass' });
  assert.equal((await kid.call('GET', `/api/people/${cast[0]!.id}`)).status, 404);
  if (cast[0]!.photo) assert.equal((await kid.call('GET', cast[0]!.photo)).status, 404);
  assert.equal((await server.client().call('GET', `/api/people/${cast[0]!.id}`)).status, 401);
});
