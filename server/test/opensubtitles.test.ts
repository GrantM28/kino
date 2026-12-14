/**
 * Finding subtitles on OpenSubtitles, against a stand-in for its API: what
 * is sent (ids, hash, Kino's key and User-Agent), signing in with the admin's
 * account, downloading into Kino, and what is refused.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { isOpenSubtitlesLink, movieHash } from '../src/opensubtitles.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let viewer: Client;
let movie: number;
const realFetch = globalThis.fetch;
const sent: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
let logins = 0;

/** OpenSubtitles as far as Kino uses it. */
async function standIn(url: URL, init: RequestInit): Promise<Response> {
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  sent.push({ url: url.href, method: init.method ?? 'GET', headers, body: init.body ? JSON.parse(String(init.body)) : null });
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.pathname === '/api/v1/login') {
    const { password } = JSON.parse(String(init.body)) as { password: string };
    if (password !== 'right') return json(401, { message: 'Invalid' });
    logins++;
    return json(200, { token: 'jwt-1', base_url: 'vip-api.opensubtitles.com', user: {} });
  }
  if (url.pathname === '/api/v1/subtitles') {
    return json(200, { data: [
      { attributes: { language: 'en', release: 'Popular.Release', download_count: 900, files: [{ file_id: 11 }] } },
      { attributes: { language: 'en', release: 'Exact.Release', download_count: 3, moviehash_match: true, hearing_impaired: true, files: [{ file_id: 12 }] } },
      { attributes: { language: 'en', release: 'Two.CDs', download_count: 5000, files: [{ file_id: 13 }, { file_id: 14 }] } },
    ] });
  }
  if (url.pathname === '/api/v1/download') {
    const { file_id } = JSON.parse(String(init.body)) as { file_id: number };
    if (file_id === 99) return json(406, { message: 'You have downloaded your allowed 5 subtitles for 24h' });
    if (file_id === 98) return json(200, { link: 'https://evil.example/x.srt', remaining: 4 });
    return json(200, { link: 'https://www.opensubtitles.com/download/abc/subfile/exact.srt', file_name: 'Exact.Release.srt', remaining: 17 });
  }
  if (url.hostname === 'www.opensubtitles.com') return new Response('1\n00:00:01,000 --> 00:00:02,000\nHello there\n');
  return new Response('not found', { status: 404 });
}

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === '127.0.0.1' ? realFetch(input, init) : standIn(url, init);
  }) as typeof fetch;
  server = await startServer({ OPENSUBTITLES_API_KEY: 'test-key' });
  const folder = path.join(server.root, 'movies', 'Heat (1995)');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'Heat (1995).mkv'), Buffer.alloc(200_000, 1));
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: path.join(server.root, 'movies') });
  await server.app.libraries.idle();
  movie = (server.app.context.db.prepare("SELECT id FROM items WHERE kind = 'movie'").get() as { id: number }).id;
  server.app.context.db.prepare('UPDATE items SET tmdb_id = 949 WHERE id = ?').run(movie);
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(() => {
  globalThis.fetch = realFetch;
  return server.close();
});

test('the OpenSubtitles hash is the size plus the first and last 64 KB summed', async () => {
  const file = path.join(server.root, 'zeros.bin');
  fs.writeFileSync(file, Buffer.alloc(131_072));
  assert.equal(await movieHash(file), '0000000000020000');
  fs.writeFileSync(file, Buffer.alloc(1000));
  assert.equal(await movieHash(file), null, 'too small to hash');
});

test('only OpenSubtitles HTTPS links are downloaded', () => {
  assert.ok(isOpenSubtitlesLink('https://www.opensubtitles.com/download/x.srt'));
  assert.ok(!isOpenSubtitlesLink('http://www.opensubtitles.com/download/x.srt'));
  assert.ok(!isOpenSubtitlesLink('https://opensubtitles.com.evil.example/x.srt'));
  assert.ok(!isOpenSubtitlesLink('https://127.0.0.1/x'));
});

test('a search sends the TMDB id, hash and language, and ranks exact matches first', async () => {
  sent.length = 0;
  const found = await admin.call('GET', `/api/items/${movie}/subtitles/search?language=en`);
  assert.equal(found.status, 200);
  assert.deepEqual((found.data as { fileId: number }[]).map(result => result.fileId), [12, 11], 'split releases left out');
  const request = sent.find(one => one.url.includes('/subtitles?'))!;
  assert.match(request.url, /^https:\/\/api\.opensubtitles\.com\/api\/v1\/subtitles\?languages=en&moviehash=[0-9a-f]{16}&tmdb_id=949&type=movie$/);
  assert.equal(request.headers['api-key'], 'test-key');
  assert.match(request.headers['user-agent']!, /^Kino v\d+\.\d+\.\d+$/);
  assert.equal(request.headers.authorization, undefined, 'no account, no token');
});

test('downloading adds the subtitles to the title; limits and foreign links are reported', async () => {
  const added = await admin.call('POST', `/api/items/${movie}/subtitles/download`, { fileId: 12, language: 'en' });
  assert.equal(added.status, 201);
  assert.equal(added.data.remaining, 17);
  const track = (added.data.subtitles as { id: number; label: string; removable: boolean }[]).find(one => one.id === added.data.id)!;
  assert.deepEqual([track.label, track.removable], ['English · OpenSubtitles', true]);
  assert.match(String((await admin.call('GET', `/api/subtitles/${track.id}.vtt`)).data), /Hello there/);

  const limited = await admin.call('POST', `/api/items/${movie}/subtitles/download`, { fileId: 99 });
  assert.equal(limited.status, 429);
  assert.match(limited.data.error, /allowed 5 subtitles/);
  assert.equal((await admin.call('POST', `/api/items/${movie}/subtitles/download`, { fileId: 98 })).status, 502);
});

test('searching and downloading are for admins', async () => {
  assert.equal((await viewer.call('GET', `/api/items/${movie}/subtitles/search?language=en`)).status, 403);
  assert.equal((await viewer.call('POST', `/api/items/${movie}/subtitles/download`, { fileId: 12 })).status, 403);
  assert.equal((await viewer.call('GET', '/api/opensubtitles')).status, 403);
  assert.equal((await admin.call('GET', `/api/items/${movie}/subtitles/search?language=x;y`)).status, 400);
});

test('the admin account is checked, then used for requests; its password is never sent back', async () => {
  const wrong = await admin.call('PUT', '/api/opensubtitles/account', { username: 'me', password: 'wrong' });
  assert.equal(wrong.status, 400);
  assert.equal((await admin.call('GET', '/api/opensubtitles')).data.username, null, 'not saved');

  const saved = await admin.call('PUT', '/api/opensubtitles/account', { username: 'me', password: 'right' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data, { available: true, username: 'me', refused: false });
  assert.ok(!JSON.stringify(saved.data).includes('right'));

  sent.length = 0;
  await admin.call('GET', `/api/items/${movie}/subtitles/search?language=en`);
  const request = sent.find(one => one.url.includes('/subtitles?'))!;
  assert.ok(request.url.startsWith('https://vip-api.opensubtitles.com/'), 'follows the host sign-in names');
  assert.equal(request.headers.authorization, 'Bearer jwt-1');
  assert.equal(logins, 1, 'the token is reused');

  await admin.call('PUT', '/api/opensubtitles/account', {});
  assert.equal((await admin.call('GET', '/api/opensubtitles')).data.username, null);
});
