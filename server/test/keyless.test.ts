/**
 * Metadata with no API key: TVmaze for shows, Wikidata + Wikipedia for movies,
 * TMDB in front when a key is set, and the rules for downloading artwork.
 * All services are stand-ins; nothing here touches the network.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileTitle } from '../src/metadata.ts';
import { genreName, mpaa } from '../src/providers/wikidata.ts';
import { bestCandidate, normalizeGenres, stripHtml, titleSimilarity } from '../src/providers/types.ts';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_JPEG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const calls: string[] = [];
let tmdbMode: 'empty' | 'down' = 'empty';
const JPEG = { 'content-type': 'image/jpeg' };

const ENTITY = {
  labels: { mul: { value: 'Arrival' } },
  sitelinks: { enwiki: { title: 'Arrival (film)' } },
  claims: {
    P577: [{ mainsnak: { datavalue: { value: { time: '+2016-11-11T00:00:00Z' } } } }, { mainsnak: { datavalue: { value: { time: '+2016-09-01T00:00:00Z' } } } }],
    P136: [{ mainsnak: { datavalue: { value: { id: 'Q471839' } } } }, { mainsnak: { datavalue: { value: { id: 'Q130232' } } } }],
    P1657: [{ mainsnak: { datavalue: { value: { id: 'Q18665339' } } } }],
    P161: [{ mainsnak: { datavalue: { value: { id: 'Q193815' } } }, qualifiers: { P453: [{ datavalue: { value: { id: 'Q90001' } } }] } }],
  },
};
const LABELS: Record<string, string> = { Q471839: 'science fiction film', Q130232: 'drama film', Q18665339: 'PG-13', Q193815: 'Amy Adams', Q90001: 'Louise Banks' };

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    calls.push(url.hostname + url.pathname);
    switch (url.hostname) {
      case 'api.themoviedb.org':
        if (tmdbMode === 'down') return new Response('busy', { status: 503 });
        return Response.json({ results: [] });
      case 'api.tvmaze.com':
        if (url.pathname === '/search/shows') {
          return Response.json([
            { show: { id: 1, name: 'Severance Pay', premiered: '1998-01-01' } },
            { show: { id: 44933, name: 'Severance', premiered: '2022-02-18', summary: '<p>Office workers <b>split</b>.</p>' } },
          ]);
        }
        if (url.pathname === '/shows/44933') {
          return Response.json({
            id: 44933, name: 'Severance', premiered: '2022-02-18', genres: ['Drama', 'Science-Fiction'], rating: { average: 8.4 },
            summary: '<p>Mark leads a team of office workers whose memories have been <i>surgically divided</i>.</p>',
            image: { original: 'https://static.tvmaze.com/uploads/images/original_untouched/1/1.jpg' },
            _embedded: {
              cast: [{ person: { name: 'Adam Scott' }, character: { name: 'Mark Scout' } }],
              images: [{ type: 'background', main: true, resolutions: { original: { url: 'https://evil.example/backdrop.jpg' } } }],
            },
          });
        }
        if (url.pathname === '/shows/44933/episodes') {
          return Response.json([
            { season: 1, number: 1, name: 'Good News About Hell', summary: '<p>Mark is promoted.</p>', image: { original: 'https://static.tvmaze.com/uploads/images/original_untouched/2/2.jpg' } },
            { season: 1, number: 2, name: 'Half Loop', summary: null, image: null },
            { season: 2, number: 1, name: 'Not in my files', summary: null, image: null },
          ]);
        }
        break;
      case 'www.wikidata.org':
        if (url.searchParams.get('action') === 'wbsearchentities') {
          return Response.json({ search: [
            { id: 'Q1', label: 'Arrival', description: 'Wikimedia disambiguation page' },
            { id: 'Q2', label: 'Arrival', description: '1996 film directed by David Twohy' },
            { id: 'Q20', label: 'Arrival', description: '2016 film by Denis Villeneuve' },
          ] });
        }
        if (url.searchParams.get('action') === 'wbgetentities') {
          const ids = (url.searchParams.get('ids') ?? '').split('|');
          return Response.json({ entities: Object.fromEntries(ids.map(id => [id, { labels: { en: { value: LABELS[id] ?? id } } }])) });
        }
        if (url.pathname === '/wiki/Special:EntityData/Q20.json') return Response.json({ entities: { Q20: ENTITY } });
        break;
      case 'en.wikipedia.org':
        if (url.pathname === '/api/rest_v1/page/summary/Arrival_(film)') {
          return Response.json({ extract: 'Arrival is a 2016 science fiction drama film.', originalimage: { source: 'https://upload.wikimedia.org/wikipedia/en/d/df/Arrival%2C_Movie_Poster.jpg' } });
        }
        break;
      case 'static.tvmaze.com':
      case 'upload.wikimedia.org':
        return new Response(TEST_JPEG, { headers: JPEG });
      case 'evil.example':
        throw new Error('the test must never contact evil.example');
    }
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;

before(async () => {
  server = await startServer({ METADATA_SOURCES: 'tmdb,tvmaze,wikidata', TMDB_API_KEY: 'k', ...ARTWORK_ENV });
  const write = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
  };
  const shows = path.join(server.root, 'tv');
  const movies = path.join(server.root, 'movies');
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E01.mkv'));
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E02 - Half Loop.mkv'));
  write(path.join(movies, 'Arrival (2016)', 'Arrival (2016).mkv'));
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
  tmdbMode = 'down';
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('shows get TVmaze details and episode titles when TMDB has no match', async () => {
  const [show] = (await admin.call('GET', '/api/search?q=severance')).data;
  assert.equal(show.title, 'Severance');
  assert.equal(show.year, 2022, 'the 2022 show, not the 1998 one');
  assert.deepEqual(show.genres, ['Drama', 'Science Fiction'], 'TVmaze genre names are normalized');
  assert.equal(show.rating, 8.4);
  assert.equal(show.overview, 'Mark leads a team of office workers whose memories have been surgically divided.');
  // Artwork is saved only where ffmpeg can re-encode it.
  if (hasFfmpeg) {
    assert.match(show.poster, /^\/api\/images\/\d+-poster\.[0-9a-f]{12}\.jpg$/, 'named with a hash of the image');
    const poster = await fetch(server.base + show.poster, { headers: { cookie: admin.cookie } });
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get('cache-control'), 'private, max-age=31536000, immutable', 'a new image gets a new name, so this one can be kept');
  }
  assert.equal(show.backdrop, null, 'artwork from a host off the allow-list is never fetched');
  const detail = (await admin.call('GET', `/api/items/${show.id}`)).data;
  assert.deepEqual(detail.cast.map(({ name, character }: { name: string; character: string | null }) => ({ name, character })), [{ name: 'Adam Scott', character: 'Mark Scout' }]);
  assert.deepEqual(detail.episodes.map((episode: { title: string; overview: string | null }) => [episode.title, episode.overview]), [
    ['Good News About Hell', 'Mark is promoted.'],
    ['Half Loop', null],
  ]);
  assert.ok(!calls.some(call => call.startsWith('evil.example')));
});

test('movies get Wikidata facts and the Wikipedia description and poster when TMDB is down', async () => {
  const [movie] = (await admin.call('GET', '/api/search?q=arrival')).data;
  assert.equal(movie.title, 'Arrival');
  assert.equal(movie.year, 2016);
  assert.deepEqual(movie.genres, ['Science Fiction', 'Drama']);
  assert.equal(movie.contentRating, 'PG-13');
  if (hasFfmpeg) assert.match(movie.poster, /^\/api\/images\/\d+-poster\.[0-9a-f]{12}\.jpg$/);
  const detail = (await admin.call('GET', `/api/items/${movie.id}`)).data;
  assert.equal(detail.item.overview, 'Arrival is a 2016 science fiction drama film.');
  assert.deepEqual(detail.cast.map(({ name, character }: { name: string; character: string | null }) => ({ name, character })), [{ name: 'Amy Adams', character: 'Louise Banks' }]);
  assert.ok(calls.includes('www.wikidata.org/wiki/Special:EntityData/Q20.json'), 'the 2016 film was chosen over the 1996 one');
});

test('fix match lists every source and pins the chosen one', async () => {
  tmdbMode = 'empty';
  const [movie] = (await admin.call('GET', '/api/search?q=arrival')).data;
  const candidates = (await admin.call('GET', `/api/items/${movie.id}/match?q=Arrival`)).data as { source: string; id: string; sourceLabel: string }[];
  assert.deepEqual(candidates.map(candidate => `${candidate.sourceLabel}:${candidate.id}`), ['Wikipedia:Q2', 'Wikipedia:Q20']);
  assert.equal((await admin.call('POST', `/api/items/${movie.id}/match`, { source: 'wikidata', id: 'Q20' })).status, 200);
  assert.equal((await admin.call('POST', `/api/items/${movie.id}/match`, { source: 'imdb', id: 'tt1' })).status, 502);
  assert.equal((await admin.call('POST', `/api/items/${movie.id}/match`, { source: 'wikidata', id: '../x' })).status, 400);
  assert.equal((await admin.call('GET', `/api/items/${movie.id}`)).data.matchLocked, true);
});

test('the active sources are reported to admins', async () => {
  const activity = (await admin.call('GET', '/api/admin/activity')).data;
  assert.deepEqual(activity.metadataSources.map((source: { label: string }) => source.label), ['TMDB', 'TVmaze', 'Wikipedia']);
});

test('helpers: genre names, MPAA ratings, HTML summaries, and choosing a result', () => {
  assert.equal(genreName('science fiction film'), 'Science Fiction');
  assert.equal(genreName('feature film'), null);
  assert.equal(mpaa('PG-13'), 'PG-13');
  assert.equal(mpaa('MPA rating R'), 'R');
  assert.equal(mpaa('unrated'), null);
  assert.equal(stripHtml('<p>One &amp; <b>two</b></p><p>three</p>'), 'One & two\n\nthree');
  assert.equal(stripHtml('&amp;lt;b&amp;gt; stays text'), '&lt;b&gt; stays text', 'decoded once, not twice');
  assert.equal(stripHtml('<scr<script>ipt>alert(1)</script>'), 'alert(1)', 'no tag survives, even one rebuilt by stripping');
  const candidates = [
    { source: 'tvmaze' as const, id: '1', title: 'The Office', year: 2001, overview: '' },
    { source: 'tvmaze' as const, id: '2', title: 'The Office', year: 2005, overview: '' },
  ];
  assert.equal(bestCandidate(candidates, 'The Office', 2005)?.id, '2');
  assert.equal(bestCandidate(candidates, 'The Office', null)?.id, '1');
});

test('loose search hits are not accepted as matches', () => {
  const hit = (title: string, year: number | null = null) => ({ source: 'tvmaze' as const, id: title, title, year, overview: '' });
  assert.equal(bestCandidate([hit("The Fledgling Demon Lord's Starter Shop", 2023)], 'Demo Show', 2023), null);
  assert.equal(bestCandidate([hit('Severance Pay', 2022)], 'Severance', 2022), null);
  assert.equal(bestCandidate([hit('Arrival', 1996)], 'Arrival', 2016), null, 'same title, different film');
  assert.equal(bestCandidate([hit('Marvel’s Agents of S.H.I.E.L.D.', 2013)], "Marvel's Agents of SHIELD", 2013)?.id, 'Marvel’s Agents of S.H.I.E.L.D.');
  assert.equal(bestCandidate([hit('Law & Order: Special Victims Unit')], 'Law and Order Special Victims Unit', null)?.id, 'Law & Order: Special Victims Unit');
  assert.equal(titleSimilarity('The Office', 'Office'), 1);
  assert.equal(bestCandidate([hit('The Office (US)', 2005)], 'The Office', 2005)?.id, 'The Office (US)');
});

test('searches use the title from the files, never one an earlier match stored', () => {
  const base = { library_path: '/m', title: 'The Fledgling Demon Lord', year: 2023 };
  assert.deepEqual(fileTitle({ ...base, kind: 'show', folder: '/m/Demo Show (2023)', path: null }), { title: 'Demo Show', year: 2023 });
  assert.deepEqual(fileTitle({ ...base, kind: 'movie', folder: '/m/Arrival (2016)', path: '/m/Arrival (2016)/arrival.1080p.mkv' }), { title: 'Arrival', year: 2016 });
  assert.deepEqual(fileTitle({ ...base, kind: 'movie', folder: '/m', path: '/m/Ocean.Drift.2019.1080p.mkv' }), { title: 'Ocean Drift', year: 2019 });
});

test('genre names from different sources share one vocabulary', () => {
  assert.deepEqual(normalizeGenres(['Science-Fiction', 'Sci-Fi & Fantasy', 'drama', 'Action & Adventure']), ['Science Fiction', 'Fantasy', 'Drama', 'Action', 'Adventure']);
});
