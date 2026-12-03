/**
 * NFO files: read safely, their ids match titles exactly (no name search),
 * their fields win over a source's, they describe a title alone when no
 * source knows it, and an edited NFO is read again. Stand-in services only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { nfoCandidates, nfoContentRating, parseNfo } from '../src/nfo.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

const KODI_MOVIE = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<!-- created by tinyMediaManager -->
<movie>
  <title>The Matrix</title>
  <originaltitle>The Matrix</originaltitle>
  <set><name>The Matrix Collection</name><overview>Films.</overview></set>
  <ratings>
    <rating name="themoviedb" max="10"><value>8.2</value><votes>20000</votes></rating>
    <rating name="imdb" max="10" default="true"><value>8.7</value><votes>1900000</votes></rating>
  </ratings>
  <plot><![CDATA[Neo learns the truth & fights <the> machines.]]></plot>
  <tagline>Welcome to the Real World.</tagline>
  <mpaa>US:R</mpaa>
  <uniqueid type="imdb" default="true">tt0133093</uniqueid>
  <uniqueid type="tmdb">603</uniqueid>
  <genre>Action</genre>
  <genre>Science Fiction</genre>
  <premiered>1999-03-30</premiered>
  <actor><name>Keanu Reeves</name><role>Neo</role><thumb>https://x.example/k.jpg</thumb></actor>
  <actor><name>Carrie-Anne Moss</name><role>Trinity</role></actor>
</movie>`;

test('a Kodi movie NFO is read: ids, ratings, plot, genres, cast; nested names are not the title', () => {
  const nfo = parseNfo(KODI_MOVIE)!;
  assert.equal(nfo.kind, 'movie');
  assert.equal(nfo.title, 'The Matrix');
  assert.equal(nfo.year, 1999);
  assert.equal(nfo.plot, 'Neo learns the truth & fights <the> machines.');
  assert.equal(nfo.tagline, 'Welcome to the Real World.');
  assert.equal(nfo.contentRating, 'R');
  assert.equal(nfo.rating, 8.7, 'the default rating');
  assert.deepEqual(nfo.genres, ['Action', 'Science Fiction']);
  assert.deepEqual(nfo.ids, { imdb: 'tt0133093', tmdb: '603' });
  assert.deepEqual(nfo.cast, [{ name: 'Keanu Reeves', character: 'Neo' }, { name: 'Carrie-Anne Moss', character: 'Trinity' }]);
});

test('older and odder NFOs: legacy id tags, a URL NFO, episode details, and nonsense', () => {
  const legacy = parseNfo('<tvshow><title>Severance</title><id>371980</id><tvdbid>371980</tvdbid><imdb_id>tt11280740</imdb_id><rating>8.7</rating><genre>Drama / Thriller</genre></tvshow>')!;
  assert.equal(legacy.kind, 'show');
  assert.deepEqual(legacy.ids, { imdb: 'tt11280740', tvdb: '371980' });
  assert.deepEqual(legacy.genres, ['Drama', 'Thriller']);
  assert.deepEqual(parseNfo('https://www.imdb.com/title/tt0133093/\n')!.ids, { imdb: 'tt0133093' });
  assert.deepEqual(parseNfo('https://www.themoviedb.org/movie/603-the-matrix')!.ids, { tmdb: '603' });
  const episode = parseNfo('<episodedetails><title>Good News About Hell</title><season>1</season><episode>1</episode><plot>Mark is promoted.</plot></episodedetails>')!;
  assert.equal(episode.kind, 'episode');
  assert.equal(episode.title, 'Good News About Hell');
  assert.equal(parseNfo('just some notes about this release'), null);
  assert.equal(parseNfo(''), null);
});

test('NFO parsing never expands entities or fetches anything, and drops markup', () => {
  const hostile = parseNfo('<?xml version="1.0"?><!DOCTYPE movie [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><movie><title>&xxe;</title><plot>a &lt;b&gt; &#65; &#x42; <scr<i>ipt>x</script></plot><uniqueid type="imdb">../../etc</uniqueid><tmdbid>1; DROP</tmdbid></movie>')!;
  assert.equal(hostile.title, '&xxe;', 'an external entity stays as text');
  assert.equal(hostile.plot, 'a <b> A B x', 'no tag survives; escaped text is text');
  assert.deepEqual(hostile.ids, {}, 'ids that are not the right shape are dropped');
});

test('content ratings and where NFOs are looked for', () => {
  assert.equal(nfoContentRating('Rated PG-13'), 'PG-13');
  assert.equal(nfoContentRating('TV-MA'), 'TV-MA');
  assert.equal(nfoContentRating('FSK 12'), 'FSK 12');
  assert.equal(nfoContentRating(null), null);
  assert.deepEqual(nfoCandidates('movie', '/m/Film (1999)/Film.mkv', '/m/Film (1999)'), [path.join('/m/Film (1999)', 'Film.nfo'), path.join('/m/Film (1999)', 'movie.nfo')]);
  assert.deepEqual(nfoCandidates('movie', '/m/Film.mkv', null), [path.join('/m', 'Film.nfo')], 'a loose movie has no movie.nfo of its own');
  assert.deepEqual(nfoCandidates('show', null, '/tv/Show'), [path.join('/tv/Show', 'tvshow.nfo')]);
});

// ---- End to end, against stand-in sources ------------------------------------

const realFetch = globalThis.fetch;
const searches: string[] = [];

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'www.wikidata.org') {
      if (url.searchParams.get('action') === 'wbsearchentities') {
        searches.push(url.searchParams.get('search') ?? '');
        return Response.json({ search: [] });
      }
      if (url.searchParams.get('list') === 'search' && url.searchParams.get('srsearch') === 'haswbstatement:P345=tt0133093') return Response.json({ query: { search: [{ title: 'Q83495' }] } });
      if (url.searchParams.get('list') === 'search') return Response.json({ query: { search: [] } });
      if (url.searchParams.get('action') === 'wbgetentities') return Response.json({ entities: {} });
      if (url.pathname === '/wiki/Special:EntityData/Q83495.json') {
        return Response.json({ entities: { Q83495: { labels: { en: { value: 'The Matrix' } }, claims: { P577: [{ mainsnak: { datavalue: { value: { time: '+1999-03-31T00:00:00Z' } } } }] } } } });
      }
    }
    if (url.hostname === 'query.wikidata.org') return Response.json({ results: { bindings: [] } });
    if (url.hostname === 'api.tvmaze.com') {
      if (url.pathname === '/search/shows') {
        searches.push(url.searchParams.get('q') ?? '');
        return Response.json([]);
      }
      if (url.pathname === '/lookup/shows' && url.searchParams.get('thetvdb') === '371980') return Response.json({ id: 44933, name: 'Severance' });
      if (url.pathname === '/shows/44933') return Response.json({ id: 44933, name: 'Severance', premiered: '2022-02-18', summary: '<p>Office workers.</p>', genres: ['Drama'] });
      if (url.pathname === '/shows/44933/episodes') return Response.json([{ season: 1, number: 1, name: 'Good News About Hell', summary: '<p>From TVmaze.</p>' }]);
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
let moviesLibrary: number;
const row = (where: string, ...params: (string | number)[]) =>
  ({ ...(server.app.context.db.prepare(`SELECT id, title, overview, tagline, year, content_rating, rating, genres, metadata_source, metadata_id FROM items WHERE ${where}`).get(...params) as Record<string, unknown>) });

before(async () => {
  server = await startServer({ METADATA_SOURCES: 'tvmaze,wikidata' });
  const write = (file: string, content = 'x') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const movies = path.join(server.root, 'movies');
  const shows = path.join(server.root, 'tv');
  // A folder name no search would match: the NFO's IMDb id finds it.
  write(path.join(movies, 'mtrx 1999 rip', 'mtrx.mkv'));
  write(path.join(movies, 'mtrx 1999 rip', 'movie.nfo'), KODI_MOVIE);
  // Home video: no source knows it; its NFO is all there is.
  write(path.join(movies, 'Grandma 80th (2019)', 'Grandma 80th (2019).mkv'));
  write(path.join(movies, 'Grandma 80th (2019)', 'Grandma 80th (2019).nfo'), '<movie><title>Grandma\'s 80th Birthday</title><plot>The whole family at the lake.</plot><genre>Family</genre><actor><name>Grandma Rose</name><role>Herself</role></actor></movie>');
  write(path.join(shows, 'sev', 'Season 01', 'sev - S01E01.mkv'));
  write(path.join(shows, 'sev', 'Season 01', 'sev - S01E01.nfo'), '<episodedetails><title>Good News About Hell (Director\'s Cut)</title><plot>My own notes.</plot></episodedetails>');
  write(path.join(shows, 'sev', 'tvshow.nfo'), '<tvshow><title>Severance</title><uniqueid type="tvdb">371980</uniqueid></tvshow>');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  moviesLibrary = (await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies })).data.id;
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('an NFO id matches the title exactly, and the NFO\'s own fields win', () => {
  const matrix = row("kind = 'movie' AND folder LIKE '%mtrx%'");
  assert.equal(matrix.metadata_source, 'wikidata');
  assert.equal(matrix.metadata_id, 'Q83495', 'found by its IMDb id');
  assert.ok(!searches.includes('mtrx'), 'no search by the messy folder name');
  assert.equal(matrix.title, 'The Matrix');
  assert.equal(matrix.overview, 'Neo learns the truth & fights <the> machines.', 'the NFO plot, not the source description');
  assert.equal(matrix.tagline, 'Welcome to the Real World.');
  assert.equal(matrix.content_rating, 'R');
  assert.equal(matrix.rating, 8.7);
  assert.deepEqual(JSON.parse(String(matrix.genres)), ['Action', 'Science Fiction']);
});

test('a title no source knows is described by its NFO alone, cast included', () => {
  const home = row("kind = 'movie' AND folder LIKE '%Grandma%'");
  assert.equal(home.metadata_source, null);
  assert.equal(home.title, "Grandma's 80th Birthday");
  assert.equal(home.overview, 'The whole family at the lake.');
  const cast = server.app.context.db.prepare('SELECT p.name, ip.character FROM item_people ip JOIN people p ON p.id = ip.person_id WHERE ip.item_id = ?').all(Number(home.id)) as { name: string; character: string }[];
  assert.deepEqual(cast.map(member => ({ ...member })), [{ name: 'Grandma Rose', character: 'Herself' }]);
});

test('a show matches by the TVDB id in tvshow.nfo, and episode NFOs win over the source', () => {
  const show = row("kind = 'show'");
  assert.equal(show.metadata_source, 'tvmaze');
  assert.equal(show.metadata_id, '44933');
  assert.ok(!searches.includes('sev'));
  const episode = row("kind = 'episode'");
  assert.equal(episode.title, "Good News About Hell (Director's Cut)");
  assert.equal(episode.overview, 'My own notes.');
});

test('an edited NFO is read again on the next scan', async () => {
  const nfo = path.join(server.root, 'movies', 'Grandma 80th (2019)', 'Grandma 80th (2019).nfo');
  fs.writeFileSync(nfo, '<movie><title>Grandma Turns 80</title><plot>Updated.</plot></movie>');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(nfo, later, later);
  await admin.call('POST', `/api/libraries/${moviesLibrary}/scan`);
  await server.app.libraries.idle();
  const home = row("kind = 'movie' AND folder LIKE '%Grandma%'");
  assert.equal(home.title, 'Grandma Turns 80');
  assert.equal(home.overview, 'Updated.');
});
