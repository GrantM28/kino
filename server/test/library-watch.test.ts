/**
 * Anime numbered straight through lands in its real season, a YouTube
 * channel's downloads get their own thumbnails and no wrong match, and a new
 * file in a watched library shows up without a scan being started.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { placeAbsolute } from '../src/parse.ts';
import { type Client, startServer, TEST_JPEG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const searches: string[] = [];
let server: TestServer;
let admin: Client;
let shows: string;

function write(file: string, contents: string | Uint8Array = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

test('an episode numbered straight through is placed by season sizes', () => {
  assert.deepEqual(placeAbsolute(50, { 1: 48, 2: 45 }), { season: 2, episode: 2 });
  assert.deepEqual(placeAbsolute(48, { 1: 48, 2: 45 }), { season: 1, episode: 48 });
  assert.deepEqual(placeAbsolute(200, { 1: 48, 2: 45 }), { season: 1, episode: 200 }, 'past the known seasons it stays as it is');
  assert.deepEqual(placeAbsolute(7, null), { season: 1, episode: 7 });
});

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.tvmaze.com') {
      if (url.pathname === '/search/shows') {
        searches.push(url.searchParams.get('q') ?? '');
        return url.searchParams.get('q')?.startsWith('Pok') ? Response.json([{ show: { id: 7, name: 'Pokémon', premiered: '2023-04-14' } }]) : Response.json([]);
      }
      if (url.pathname === '/shows/7') return Response.json({ id: 7, name: 'Pokémon', premiered: '2023-04-14', genres: ['Anime'] });
      if (url.pathname === '/shows/7/episodes') {
        const episodes = [];
        for (let number = 1; number <= 48; number++) episodes.push({ season: 1, number, name: `First ${number}` });
        for (let number = 1; number <= 45; number++) episodes.push({ season: 2, number, name: `Second ${number}` });
        return Response.json(episodes);
      }
    }
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  server = await startServer({ METADATA_SOURCES: 'tvmaze' });
  shows = path.join(server.root, 'tv');
  write(path.join(shows, 'Pokémon', '[Some-Stuffs] Pocket Monsters (2023) 50 (1080p) [C282D06B].mkv'));
  write(path.join(shows, 'Pokémon', '[Some-Stuffs] Pocket Monsters (2023) 3 (1080p) [61476F0D].mkv'));
  write(path.join(shows, 'Aphmau', 'Becoming a ROYAL KITTEN! [aaaaaaaaaaa].mp4'));
  write(path.join(shows, 'Aphmau', 'Becoming a ROYAL KITTEN! [aaaaaaaaaaa].jpg'), TEST_JPEG);
  write(path.join(shows, 'Aphmau', 'Having MONSTER TWINS [bbbbbbbbbbb].mp4'));
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

const episodesOf = (folder: string) => server.app.db.prepare(
  "SELECT e.season, e.episode, e.title, e.poster FROM items e JOIN items s ON s.id = e.parent_id WHERE s.folder = ? ORDER BY e.season, e.episode",
).all(path.join(shows, folder)) as { season: number; episode: number; title: string; poster: string | null }[];

test("anime numbered straight through goes to its real season, with the source's titles", () => {
  assert.deepEqual(episodesOf('Pokémon').map(row => `${row.season}x${row.episode} ${row.title}`), ['1x3 First 3', '2x2 Second 2']);
});

test("a YouTube channel isn't looked up by name, and takes its pictures from the thumbnails beside the videos", () => {
  assert.ok(!searches.some(query => query.startsWith('Aphmau')), 'a channel numbered by year is never matched to a show by name');
  const show = server.app.db.prepare('SELECT poster, backdrop FROM items WHERE folder = ?').get(path.join(shows, 'Aphmau')) as { poster: string | null; backdrop: string | null };
  assert.ok(show.poster && show.backdrop, 'the poster and backdrop come from the first video with a thumbnail');
  const episodes = episodesOf('Aphmau');
  assert.ok(episodes.find(row => row.title.startsWith('Becoming'))?.poster, "the thumbnail is that episode's still");
});

test('a new file in a watched library shows up without starting a scan', async () => {
  server.app.libraries.watchQuietMs = 200;
  write(path.join(shows, 'Pokémon', '[Some-Stuffs] Pocket Monsters (2023) 4 (1080p) [0D0D0D0D].mkv'));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && episodesOf('Pokémon').length < 3) await new Promise(resolve => setTimeout(resolve, 100));
  await server.app.libraries.idle();
  assert.equal(episodesOf('Pokémon').length, 3, 'the watcher scanned the library');
  assert.ok(episodesOf('Pokémon').some(row => row.season === 1 && row.episode === 4), "placed by the show's season sizes already known");
});

test('a quick rescan, which reuses unchanged folders, still sees files removed and added', async () => {
  fs.rmSync(path.join(shows, 'Aphmau', 'Having MONSTER TWINS [bbbbbbbbbbb].mp4'));
  write(path.join(shows, 'Aphmau', 'Who SLAPPED APHMAU？! [ccccccccccc].mp4'));
  server.app.libraries.scan();
  await server.app.libraries.idle();
  assert.deepEqual(episodesOf('Aphmau').map(row => row.title).sort(), ['Becoming a ROYAL KITTEN!', 'Who SLAPPED APHMAU？!']);
});
