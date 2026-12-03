/**
 * Metadata from a stand-in for TMDB: details, genres, cast and ratings land on
 * items; My List and genre browsing use them; an admin can fix a wrong match;
 * and image paths TMDB returns are checked before they're fetched.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { MAX_IMAGE_WIDTH, reencodeArgs, reencodeImage } from '../src/images.ts';
import { imageExtension } from '../src/metadata.ts';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_JPEG, TEST_PNG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const requested: string[] = [];

const MOVIES: Record<number, object> = {
  603: {
    id: 603, title: 'The Matrix', overview: 'A hacker learns the truth.', tagline: 'Welcome to the Real World.', vote_average: 8.2, release_date: '1999-03-30',
    poster_path: '/matrix.jpg', backdrop_path: '/matrix-bg.jpg', genres: [{ name: 'Action' }, { name: 'Science Fiction' }],
    credits: { cast: [{ name: 'Keanu Reeves', character: 'Neo' }, { name: 'Carrie-Anne Moss', character: 'Trinity' }] },
    release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'R' }] }] },
  },
  604: {
    id: 604, title: 'The Matrix Reloaded', overview: 'The sequel.', vote_average: 7, release_date: '2003-05-15',
    poster_path: '../../../../etc/passwd', backdrop_path: null, genres: [{ name: 'Action' }], credits: { cast: [] }, release_dates: { results: [] },
  },
};

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.themoviedb.org') {
      requested.push(url.pathname + url.search.replace(/api_key=[^&]+/, 'api_key=…'));
      if (url.pathname === '/3/search/movie') {
        return Response.json({ results: [{ id: 603, title: 'The Matrix', release_date: '1999-03-30', overview: 'A hacker learns the truth.' }, { id: 604, title: 'The Matrix Reloaded', release_date: '2003-05-15', overview: 'The sequel.' }] });
      }
      const movie = /^\/3\/movie\/(\d+)$/.exec(url.pathname);
      if (movie && MOVIES[Number(movie[1])]) return Response.json(MOVIES[Number(movie[1])]);
      return new Response('{}', { status: 404 });
    }
    if (url.hostname === 'image.tmdb.org') {
      requested.push(url.pathname);
      return new Response(TEST_PNG, { headers: { 'content-type': 'image/png' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;
let viewer: Client;

before(async () => {
  server = await startServer({ TMDB_API_KEY: 'test-key', METADATA_SOURCES: 'tmdb', ...ARTWORK_ENV });
  const media = path.join(server.root, 'media');
  fs.mkdirSync(path.join(media, 'The Matrix (1999)'), { recursive: true });
  fs.writeFileSync(path.join(media, 'The Matrix (1999)', 'the matrix (1999).mp4'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
  assert.equal((await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: media })).status, 201);
  await server.app.libraries.idle();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('TMDB details fill in the title, overview, genres, rating, age rating, tagline, cast and artwork', async () => {
  const [movie] = (await admin.call('GET', '/api/search?q=matrix')).data;
  assert.equal(movie.title, 'The Matrix', 'the properly capitalized title replaces the file name');
  assert.deepEqual(movie.genres, ['Action', 'Science Fiction']);
  assert.equal(movie.rating, 8.2);
  assert.equal(movie.contentRating, 'R');
  // Artwork is saved only where ffmpeg can re-encode it.
  if (hasFfmpeg) assert.match(movie.poster, /^\/api\/images\/\d+-poster\.[0-9a-f]{12}\.png$/, 'a PNG stays a PNG');
  const detail = (await admin.call('GET', `/api/items/${movie.id}`)).data;
  assert.equal(detail.tagline, 'Welcome to the Real World.');
  assert.deepEqual({ name: detail.cast[0].name, character: detail.cast[0].character }, { name: 'Keanu Reeves', character: 'Neo' });
  assert.ok(requested.some(entry => decodeURIComponent(entry).startsWith('/3/movie/603?append_to_response=credits,release_dates')));
  assert.ok(requested.includes('/t/p/w500/matrix.jpg'));
});

test('My List is per user', async () => {
  const [movie] = (await viewer.call('GET', '/api/search?q=matrix')).data;
  assert.equal(movie.inList, false);
  assert.equal((await viewer.call('PUT', `/api/items/${movie.id}/list`, { inList: true })).status, 200);
  assert.deepEqual((await viewer.call('GET', '/api/mylist')).data.map((item: { title: string }) => item.title), ['The Matrix']);
  assert.equal((await viewer.call('GET', '/api/home')).data.myList.length, 1);
  assert.equal((await admin.call('GET', '/api/mylist')).data.length, 0);
  await viewer.call('PUT', `/api/items/${movie.id}/list`, { inList: false });
  assert.equal((await viewer.call('GET', '/api/mylist')).data.length, 0);
});

test('genres can be listed and browsed', async () => {
  assert.deepEqual((await viewer.call('GET', '/api/genres')).data, [{ name: 'Action', count: 1 }, { name: 'Science Fiction', count: 1 }]);
  assert.equal((await viewer.call('GET', '/api/browse?genre=Science%20Fiction')).data.length, 1);
  assert.equal((await viewer.call('GET', '/api/browse?genre=Act')).data.length, 0, 'whole genre names only');
  assert.equal((await viewer.call('GET', '/api/browse?genre=%25')).data.length, 0, 'wildcards are literal');
});

test('an admin can fix a wrong match, and unsafe image paths from TMDB are not fetched', async () => {
  const [movie] = (await admin.call('GET', '/api/search?q=matrix')).data;
  assert.equal((await viewer.call('GET', `/api/items/${movie.id}/match`)).status, 403);
  const candidates = (await admin.call('GET', `/api/items/${movie.id}/match?q=matrix`)).data;
  assert.deepEqual(candidates.map((candidate: { source: string; id: string }) => `${candidate.source}:${candidate.id}`), ['tmdb:603', 'tmdb:604']);
  requested.length = 0;
  assert.equal((await admin.call('POST', `/api/items/${movie.id}/match`, { source: 'tmdb', id: '604' })).status, 200);
  const detail = (await admin.call('GET', `/api/items/${movie.id}`)).data;
  assert.equal(detail.item.title, 'The Matrix Reloaded');
  assert.equal(detail.matchLocked, true);
  assert.ok(!requested.some(entry => entry.includes('passwd')), 'a traversal path from TMDB is never requested');
  // A rescan keeps the admin's choice instead of searching again.
  await admin.call('POST', '/api/libraries/1/refresh-metadata');
  await server.app.libraries.idle();
  assert.equal((await admin.call('GET', `/api/items/${movie.id}`)).data.item.title, 'The Matrix Reloaded');
});

test('only real JPEG, PNG or WebP data is saved as artwork, whatever the server says it is', () => {
  assert.equal(imageExtension(Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 0])), '.jpg');
  assert.equal(imageExtension(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), '.png');
  assert.equal(imageExtension(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')])), '.webp');
  assert.equal(imageExtension(Buffer.from('<html><script>alert(1)</script>')), null, 'HTML labelled as an image');
  assert.equal(imageExtension(Buffer.from('RIFF....WAVEfmt ')), null, 'a RIFF file that is not WebP');
  assert.equal(imageExtension(Buffer.from([0x50, 0x4b, 0x03, 0x04])), null, 'a ZIP archive');
  assert.equal(imageExtension(Buffer.alloc(0)), null);
});

test('artwork is re-encoded by ffmpeg from a fixed input format, reading stdin only', () => {
  const args = reencodeArgs('.webp', '/data/images/1-poster.jpg');
  const joined = args.join(' ');
  assert.ok(joined.includes('-protocol_whitelist pipe,file'));
  assert.ok(joined.includes('-f webp_pipe -i pipe:0'), 'the format the bytes were checked to be, never a guess');
  assert.ok(joined.includes('-map_metadata -1'));
  assert.ok(joined.includes(`scale='min(${MAX_IMAGE_WIDTH},iw)':-2`));
  assert.ok(joined.includes('-c:v mjpeg'));
  assert.equal(args.at(-1), '/data/images/1-poster.jpg');
  assert.ok(reencodeArgs('.png', 'x.png').join(' ').includes('-c:v png'), 'PNG stays PNG, transparency included');
});

test('what is stored is a fresh image: anything riding along is gone, and broken data stores nothing', { skip: hasFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const dir = fs.mkdtempSync(path.join(server.root, 'reencode-'));
  // A real JPEG with a ZIP and markup appended, as a polyglot file would have.
  const hostile = Buffer.concat([TEST_JPEG, Buffer.from('PK\x03\x04<script>alert("riding along")</script>')]);
  const out = path.join(dir, 'clean.jpg');
  assert.equal(await reencodeImage('ffmpeg', '.jpg', hostile, out), true);
  const stored = fs.readFileSync(out);
  assert.equal(imageExtension(stored), '.jpg');
  assert.ok(!stored.includes('riding along'), 'the appended data is not in the stored file');

  const broken = path.join(dir, 'broken.jpg');
  assert.equal(await reencodeImage('ffmpeg', '.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), broken), false);
  assert.equal(await reencodeImage('kino-no-ffmpeg', '.jpg', TEST_JPEG, path.join(dir, 'none.jpg')), false, 'no ffmpeg, no artwork');

  // An enormous original is scaled down.
  const huge = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=navy:s=4000x6000', '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1']);
  const scaled = path.join(dir, 'scaled.jpg');
  assert.equal(await reencodeImage('ffmpeg', '.jpg', huge, scaled), true);
  const size = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', scaled], { encoding: 'utf8' }).trim();
  assert.equal(size, `${MAX_IMAGE_WIDTH},2880`);
});
