/**
 * Trailers: files beside the media in the usual layouts, which are never
 * scanned as titles; YouTube trailers from TMDB, Wikidata and NFO files; and
 * trailer streams guarded like the titles they belong to.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmdbTrailer } from '../src/providers/tmdb.ts';
import { wikidataTrailer } from '../src/providers/wikidata.ts';
import { isTrailerFile, youtubeId, youtubeIdFromUrl } from '../src/trailers.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

test('YouTube ids are taken only from YouTube links, in the forms NFO files use', () => {
  assert.equal(youtubeIdFromUrl('plugin://plugin.video.youtube/?action=play_video&videoid=YoHD9XEInc0'), 'YoHD9XEInc0');
  assert.equal(youtubeIdFromUrl('plugin://plugin.video.youtube/play/?video_id=YoHD9XEInc0'), 'YoHD9XEInc0');
  assert.equal(youtubeIdFromUrl('https://www.youtube.com/watch?v=YoHD9XEInc0&t=3'), 'YoHD9XEInc0');
  assert.equal(youtubeIdFromUrl('https://youtu.be/YoHD9XEInc0'), 'YoHD9XEInc0');
  assert.equal(youtubeIdFromUrl('https://www.youtube.com/embed/YoHD9XEInc0'), 'YoHD9XEInc0');
  assert.equal(youtubeIdFromUrl('https://example.com/trailer.mp4'), null);
  assert.equal(youtubeIdFromUrl('https://www.youtube.com/watch?v=tooshort'), null);
  assert.equal(youtubeIdFromUrl('https://www.youtube.com/watch?v=YoHD9XEInc0toolong'), null);
  assert.equal(youtubeId('"><script>'), null);
});

test('TMDB: official trailers first, then any trailer, then teasers; never another site or a clip', () => {
  assert.equal(tmdbTrailer([
    { site: 'YouTube', type: 'Featurette', key: 'aaaaaaaaaaa', official: true, iso_639_1: 'en' },
    { site: 'Vimeo', type: 'Trailer', key: 'bbbbbbbbbbb', official: true, iso_639_1: 'en' },
    { site: 'YouTube', type: 'Teaser', key: 'ccccccccccc', official: true, iso_639_1: 'en' },
    { site: 'YouTube', type: 'Trailer', key: 'ddddddddddd', official: false, iso_639_1: 'en' },
    { site: 'YouTube', type: 'Trailer', key: 'eeeeeeeeeee', official: true, iso_639_1: 'en' },
  ]), 'eeeeeeeeeee');
  assert.equal(tmdbTrailer([{ site: 'YouTube', type: 'Teaser', key: 'ccccccccccc' }]), 'ccccccccccc');
  assert.equal(tmdbTrailer([{ site: 'YouTube', type: 'Clip', key: 'ccccccccccc' }]), null);
  assert.equal(tmdbTrailer(undefined), null);
});

test('Wikidata: only a YouTube video marked as the trailer, never a full-film upload', () => {
  const video = (id: string, role?: string) => ({ mainsnak: { datavalue: { value: id } }, ...(role ? { qualifiers: { P3831: [{ datavalue: { value: { id: role } } }] } } : {}) });
  assert.equal(wikidataTrailer({ claims: { P1651: [video('fullfilm001'), video('YoHD9XEInc0', 'Q622550')] } }), 'YoHD9XEInc0');
  assert.equal(wikidataTrailer({ claims: { P1651: [video('fullfilm001'), video('fullfilm002', 'Q24862')] } }), null);
  assert.equal(wikidataTrailer({}), null);
});

test('trailer file names are recognised without catching titles that merely contain the word', () => {
  for (const name of ['trailer.mp4', 'Trailer2.mkv', 'Heat (1995)-trailer.mp4', 'Heat.1995.trailer.mkv', 'heat_trailer.mov']) assert.ok(isTrailerFile(name), name);
  for (const name of ['Trailer Park Boys - S01E01.mkv', 'The Trailer (2020).mkv', 'Trailers.mkv', 'Heat (1995).mkv']) assert.ok(!isTrailerFile(name), name);
});

let server: TestServer;
let admin: Client;
let moviesLibrary: number;
let showsLibrary: number;
const video = 'not really a video, but the scanner only needs a file';

interface Detail { item: { id: number; title: string }; trailers: { files: { id: number; name: string }[]; youtube: string | null } }

before(async () => {
  server = await startServer();
  const write = (file: string, content = video) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const movies = path.join(server.root, 'movies');
  const shows = path.join(server.root, 'tv');
  // A movie in its own folder: a Trailers folder and a trailer.mp4.
  write(path.join(movies, 'Inception (2010)', 'Inception (2010).mkv'));
  write(path.join(movies, 'Inception (2010)', 'Trailers', 'Teaser.mp4'));
  write(path.join(movies, 'Inception (2010)', 'trailer.mp4'));
  write(path.join(movies, 'Inception (2010)', 'movie.nfo'), '<movie><title>Inception</title><trailer>plugin://plugin.video.youtube/?action=play_video&amp;videoid=YoHD9XEInc0</trailer></movie>');
  // Movies loose in the library root: only `<movie>-trailer` belongs to a movie there.
  write(path.join(movies, 'Heat (1995).mkv'));
  write(path.join(movies, 'Heat (1995)-trailer.mp4'));
  write(path.join(movies, 'Ronin (1998).mkv'));
  write(path.join(movies, 'trailer.mp4'));
  write(path.join(shows, 'Severance (2022)', 'Season 01', 'Severance - S01E01.mkv'));
  write(path.join(shows, 'Severance (2022)', 'trailer.mkv'));
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  moviesLibrary = (await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies })).data.id;
  showsLibrary = (await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows })).data.id;
  await server.app.libraries.idle();
});

after(() => server.close());

const titles = async (library: number) => ((await admin.call('GET', `/api/libraries/${library}/items`)).data as { id: number; title: string }[]);
const detail = async (client: Client, id: number) => (await client.call('GET', `/api/items/${id}`)).data as Detail;
const byTitle = async (library: number, title: string) => (await titles(library)).find(item => item.title === title)!;

test('trailer files are never scanned as movies of their own', async () => {
  assert.deepEqual((await titles(moviesLibrary)).map(item => item.title).sort(), ['Heat', 'Inception', 'Ronin']);
});

test('each title lists the trailer files laid out for it, and an NFO names a YouTube trailer', async () => {
  const inception = await detail(admin, (await byTitle(moviesLibrary, 'Inception')).id);
  assert.deepEqual(inception.trailers.files.map(file => file.name), ['Teaser', 'Trailer']);
  assert.equal(inception.trailers.youtube, 'YoHD9XEInc0');
  const heat = await detail(admin, (await byTitle(moviesLibrary, 'Heat')).id);
  assert.deepEqual(heat.trailers.files.map(file => file.name), ['Trailer']);
  assert.equal(heat.trailers.youtube, null);
  // The root's trailer.mp4 belongs to no movie: the root is not Ronin's own folder.
  assert.deepEqual((await detail(admin, (await byTitle(moviesLibrary, 'Ronin')).id)).trailers.files, []);
  const severance = await detail(admin, (await byTitle(showsLibrary, 'Severance')).id);
  assert.deepEqual(severance.trailers.files.map(file => file.name), ['Trailer']);
});

test('a trailer streams to whoever may see its title, and to nobody else', async () => {
  const heat = await detail(admin, (await byTitle(moviesLibrary, 'Heat')).id);
  const stream = await admin.call('GET', `/api/trailers/${heat.trailers.files[0]!.id}`);
  assert.equal(stream.status, 200);
  assert.equal(stream.data, video);
  assert.equal((await server.client().call('GET', `/api/trailers/${heat.trailers.files[0]!.id}`)).status, 401);

  assert.equal((await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' })).status, 201);
  const viewerId = ((await admin.call('GET', '/api/users')).data as { id: number; username: string }[]).find(user => user.username === 'viewer')!.id;
  assert.equal((await admin.call('PATCH', `/api/users/${viewerId}`, { libraries: [showsLibrary] })).status, 200);
  const viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
  assert.equal((await viewer.call('GET', `/api/trailers/${heat.trailers.files[0]!.id}`)).status, 404, 'a hidden title\'s trailer does not exist');
  assert.equal((await viewer.call('GET', '/api/trailers/99999')).status, 404);
});

test('a trailer file that is removed is forgotten on the next scan', async () => {
  fs.rmSync(path.join(server.root, 'movies', 'Inception (2010)', 'Trailers'), { recursive: true });
  await admin.call('POST', `/api/libraries/${moviesLibrary}/scan`);
  await server.app.libraries.idle();
  const inception = await detail(admin, (await byTitle(moviesLibrary, 'Inception')).id);
  assert.deepEqual(inception.trailers.files.map(file => file.name), ['Trailer']);
});
