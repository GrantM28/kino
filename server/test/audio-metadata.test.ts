/** Fix match and hand edits for albums and audiobooks, kept through rescans. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { applyLibraryEdits, byTitle, cleanAudioEdits, searchTitle } from '../src/audio-metadata.ts';
import { retryTiming } from '../src/providers/types.ts';
import { ARTWORK_ENV, type Client, hasFfmpeg, startServer, TEST_PNG, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const realGap = retryTiming.gapMs;
let server: TestServer;
let admin: Client;
let viewer: Client;
let album: number;
let book: number;
let musicLibrary: number;
const asked: string[] = [];

const MBID = '0b2a1c6e-1111-4222-8333-944455556666';

before(async () => {
  retryTiming.gapMs = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    asked.push(url.href);
    if (url.hostname === 'musicbrainz.org' && url.pathname === '/ws/2/release-group/') {
      return Response.json({ 'release-groups': [{ id: MBID, title: 'In Rainbows', 'primary-type': 'Album', 'first-release-date': '2007-10-10', 'artist-credit': [{ name: 'Radiohead' }] }] });
    }
    if (url.hostname === 'musicbrainz.org' && url.pathname === `/ws/2/release-group/${MBID}`) {
      return Response.json({ id: MBID, title: 'In Rainbows', 'first-release-date': '2007-10-10', genres: [{ name: 'art rock', count: 5 }, { name: 'alternative rock', count: 9 }] });
    }
    if (url.hostname === 'coverartarchive.org') return new Response(TEST_PNG, { headers: { 'Content-Type': 'image/png' } });
    const fourthWing = {
      asin: 'B0BVD25SYT', title: 'Fourth Wing', subtitle: 'Empyrean, Book 1', authors: [{ name: 'Rebecca Yarros' }], narrators: [{ name: 'Rebecca Soler' }, { name: 'Teddy Hamilton' }],
      release_date: '2023-05-02', runtime_length_min: 1322, series: [{ title: 'The Empyrean', sequence: '1' }],
      publisher_summary: '<p>Twenty-year-old <b>Violet</b>…</p>', product_images: { 500: 'https://m.media-amazon.com/images/I/a._SL500_.jpg' },
      category_ladders: [{ ladder: [{ name: 'Science Fiction & Fantasy' }, { name: 'Fantasy' }, { name: 'Epic' }] }, { ladder: [{ name: 'Science Fiction & Fantasy' }, { name: 'Fantasy' }] }],
    };
    if (url.hostname === 'api.audible.com' && url.pathname === '/1.0/catalog/products') return Response.json({ products: [fourthWing] });
    if (url.hostname === 'api.audible.com' && url.pathname === '/1.0/catalog/products/B0BVD25SYT') return Response.json({ product: fourthWing });
    if (url.hostname === 'm.media-amazon.com') return new Response(TEST_PNG, { headers: { 'Content-Type': 'image/png' } });
    if (url.hostname === 'openlibrary.org' && url.pathname === '/search.json') {
      return Response.json({ docs: [{ key: '/works/OL123W', title: 'Fourth Wing', author_name: ['Rebecca Yarros'], first_publish_year: 2023, cover_i: 42 }] });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  server = await startServer(ARTWORK_ENV);
  for (const folder of ['music', 'books']) fs.mkdirSync(path.join(server.root, folder), { recursive: true });
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  musicLibrary = (await admin.call('POST', '/api/libraries', { name: 'Music', kind: 'music', path: path.join(server.root, 'music') })).data.id;
  const books = (await admin.call('POST', '/api/libraries', { name: 'Books', kind: 'audiobooks', path: path.join(server.root, 'books') })).data.id;
  await server.app.libraries.idle();
  const db = server.app.context.db;
  const artist = Number(db.prepare("INSERT INTO artists (library_id, name, sort_name, added_at) VALUES (?, 'Radiohead', 'radiohead', 1)").run(musicLibrary).lastInsertRowid);
  album = Number(db.prepare("INSERT INTO albums (library_id, artist_id, title, sort_title, folder, added_at, year) VALUES (?, ?, 'In Rainbows', 'in rainbows', '/x', 1, 1999)").run(musicLibrary, artist).lastInsertRowid);
  book = Number(db.prepare("INSERT INTO books (library_id, title, sort_title, author, folder, added_at) VALUES (?, 'Fourth Wing (Unabridged)', 'fourth wing', 'Yarros', '/y', 1)").run(books).lastInsertRowid);
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(async () => {
  globalThis.fetch = realFetch;
  retryTiming.gapMs = realGap;
  await server.close();
});

test('only admins can fix matches, edit details, or fetch cover previews', async () => {
  assert.equal((await viewer.call('GET', `/api/albums/${album}/edit`)).status, 403);
  assert.equal((await viewer.call('GET', `/api/books/${book}/match`)).status, 403);
  assert.equal((await viewer.call('PUT', `/api/books/${book}/edit`, { title: 'Mine' })).status, 403);
  assert.equal((await viewer.call('GET', `/api/image-preview?url=${encodeURIComponent('https://coverartarchive.org/release-group/x/front-250')}`)).status, 403);
});

test('previews come only from the cover services and artwork sources', async () => {
  for (const url of ['https://example.com/a.jpg', 'http://coverartarchive.org/x', 'https://evilarchive.org/x', 'file:///etc/passwd']) {
    assert.equal((await admin.call('GET', `/api/image-preview?url=${encodeURIComponent(url)}`)).status, 404, url);
  }
  const ok = await admin.call('GET', `/api/image-preview?url=${encodeURIComponent(`https://coverartarchive.org/release-group/${MBID}/front-250`)}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
});

test("an album's Fix match searches MusicBrainz with its title and artist", async () => {
  const found = await admin.call('GET', `/api/albums/${album}/match`);
  assert.equal(found.status, 200);
  assert.equal(found.data.title, 'In Rainbows');
  assert.equal(found.data.by, 'Radiohead');
  assert.deepEqual(found.data.results.map((result: { title: string; byline: string; year: number; source: string }) => [result.title, result.byline, result.year, result.source]), [['In Rainbows', 'Radiohead', 2007, 'musicbrainz']]);
  assert.ok(asked.some(url => new URL(url).hostname === 'musicbrainz.org' && decodeURIComponent(url).includes('artist:"Radiohead"')));
});

test("choosing an album match sets its year, genres and cover, and a rescan keeps them", async () => {
  const matched = await admin.call('POST', `/api/albums/${album}/match`, { source: 'musicbrainz', id: MBID });
  assert.equal(matched.status, 200, JSON.stringify(matched.data));
  assert.equal(matched.data.fields.year, 2007);
  assert.deepEqual(matched.data.fields.genres, ['Alternative Rock', 'Art Rock']);
  assert.equal(matched.data.fields.title, 'In Rainbows');
  if (hasFfmpeg) assert.match(matched.data.cover, new RegExp(`^/api/audio-art/album-${album}\\.[0-9a-f]{12}\\.jpg$`));
  // A scan reading the tags again puts its own values back, then the edits win.
  const db = server.app.context.db;
  db.prepare("UPDATE albums SET year = 1999, genres = '[\"Rock\"]' WHERE id = ?").run(album);
  applyLibraryEdits(db, 'album', musicLibrary);
  const view = (await admin.call('GET', `/api/albums/${album}`)).data.album;
  assert.equal(view.year, 2007);
  assert.deepEqual(view.genres, ['Alternative Rock', 'Art Rock']);
});

test("an album's title comes from its tags, so it can't be edited here", async () => {
  const response = await admin.call('PUT', `/api/albums/${album}/edit`, { title: 'Something else' });
  assert.equal(response.status, 400);
  assert.equal((await admin.call('GET', `/api/albums/${album}`)).data.album.title, 'In Rainbows');
});

test("a book's Fix match uses Audible and Open Library, and takes the title, author, narrator and description", async () => {
  const found = await admin.call('GET', `/api/books/${book}/match?title=Fourth%20Wing&by=Yarros`);
  assert.deepEqual(found.data.results.map((result: { source: string }) => result.source), ['audible', 'openlibrary']);
  assert.equal(found.data.results[0].overview, 'Read by Rebecca Soler, Teddy Hamilton · The Empyrean #1 · 22 h 2 min');
  const matched = await admin.call('POST', `/api/books/${book}/match`, { source: 'audible', id: 'B0BVD25SYT' });
  assert.equal(matched.status, 200, JSON.stringify(matched.data));
  const detail = (await admin.call('GET', `/api/books/${book}`)).data;
  assert.equal(detail.title, 'Fourth Wing');
  assert.equal(detail.author, 'Rebecca Yarros');
  assert.equal(detail.narrator, 'Rebecca Soler, Teddy Hamilton');
  assert.equal(detail.year, 2023);
  assert.equal(detail.overview, 'Twenty-year-old Violet…');
  assert.deepEqual(detail.genres, ['Science Fiction & Fantasy', 'Fantasy', 'Epic']);
});

test('a match from a source that is not for that kind, or an unknown id, is refused', async () => {
  assert.equal((await admin.call('POST', `/api/books/${book}/match`, { source: 'musicbrainz', id: MBID })).status, 400);
  assert.equal((await admin.call('POST', `/api/albums/${album}/match`, { source: 'musicbrainz', id: '../../etc' })).status, 400);
  assert.equal((await admin.call('POST', `/api/books/${book}/match`, { source: 'openlibrary', id: 'OL1W/../x' })).status, 400);
});

test("a book's details can be edited by hand, checked, and then forgotten", async () => {
  assert.equal((await admin.call('PUT', `/api/books/${book}/edit`, { year: 99999 })).status, 400);
  assert.equal((await admin.call('PUT', `/api/books/${book}/edit`, { title: '' })).status, 400);
  const saved = await admin.call('PUT', `/api/books/${book}/edit`, { narrator: 'Rebecca Soler', genres: ['Fantasy', 'Fantasy', ' Romance '] });
  assert.equal(saved.status, 200);
  assert.ok(saved.data.edited.includes('narrator'));
  const detail = (await admin.call('GET', `/api/books/${book}`)).data;
  assert.equal(detail.narrator, 'Rebecca Soler');
  assert.deepEqual(detail.genres, ['Fantasy', 'Romance']);

  const reverted = await admin.call('DELETE', `/api/books/${book}/edit`);
  assert.equal(reverted.status, 200);
  assert.deepEqual(reverted.data.edited, []);
  assert.equal(reverted.data.match, null);
  const row = server.app.context.db.prepare('SELECT edits, cover FROM books WHERE id = ?').get(book) as { edits: string | null; cover: string | null };
  assert.equal(row.edits, null);
  assert.equal(row.cover, null);
});

test('edits are checked field by field', () => {
  assert.throws(() => cleanAudioEdits('album', { overview: 'x' }), /can't be changed/);
  assert.throws(() => cleanAudioEdits('book', { genres: 'Fantasy' }), /list/);
  assert.deepEqual(cleanAudioEdits('book', { year: '', author: '  ' }), { year: null, author: null });
});

test("edition labels are left out of what is searched for", () => {
  assert.equal(searchTitle('Fourth Wing (Unabridged)'), 'Fourth Wing');
  assert.equal(searchTitle('Dune [Dramatized Adaptation]'), 'Dune');
  assert.equal(searchTitle('The Abridged Life (Abridged Edition)'), 'The Abridged Life');
  assert.equal(searchTitle('(Unabridged)'), '(Unabridged)');
});

test('book searches leave out the author, series tags and the book number that file names carry', () => {
  assert.equal(searchTitle('Sarah J. Maas [Throne of Glass 06] Tower of Dawn', 'Sarah J. Maas'), 'Tower of Dawn');
  assert.equal(searchTitle('Throne of Glass bk 1', 'Sarah J. Maas'), 'Throne of Glass');
  assert.equal(searchTitle('Fourth Wing - Empyrean - Book 1', 'Rebecca Yarros'), 'Fourth Wing');
  assert.equal(searchTitle('Empyrean 01 - Fourth Wing', 'Rebecca Yarros'), 'Fourth Wing');
  assert.equal(searchTitle('Rebecca Yarros - Iron Flame (Unabridged)', 'Rebecca Yarros'), 'Iron Flame');
  assert.equal(searchTitle('Iron Flame (The Empyrean, #2)', 'Rebecca Yarros'), 'Iron Flame');
  assert.equal(searchTitle('Lightlark', 'Alex Aster'), 'Lightlark');
  assert.equal(searchTitle('Catch-22', 'Joseph Heller'), 'Catch-22', 'a number that is part of the title stays');
  assert.equal(searchTitle('1984', 'George Orwell'), '1984', 'and a title that is only a number');
  assert.equal(searchTitle('The Lord of the Rings - The Two Towers'), 'The Lord of the Rings - The Two Towers', 'a dash alone keeps every part');
});

test('a result named what was searched for comes first, otherwise the source keeps its order', () => {
  const results = [{ title: 'Empire of Storms' }, { title: 'Queen of Shadows' }, { title: 'Throne of Glass: Throne of Glass, Book 1' }, { title: 'Throne of Glass' }];
  assert.deepEqual(byTitle(results, 'Throne of Glass').map(result => result.title), ['Throne of Glass', 'Throne of Glass: Throne of Glass, Book 1', 'Empire of Storms', 'Queen of Shadows']);
});
