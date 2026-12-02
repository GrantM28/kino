/** The admin folder picker lists folders only, only inside LIBRARY_ROOTS, and only for admins. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let media = '';

let outside = '';

before(async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kino-folders-')));
  media = path.join(base, 'media');
  outside = path.join(base, 'private');
  for (const folder of ['Movies/Arrival (2016)', 'TV', '.hidden', '@eaDir', '#recycle']) fs.mkdirSync(path.join(media, folder), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(media, 'notes.txt'), 'not a folder');
  server = await startServer({ LIBRARY_ROOTS: media });
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
});

after(async () => {
  await server.close();
  fs.rmSync(path.dirname(media), { recursive: true, force: true });
});


test('only admins can browse folders', async () => {
  await admin.call('POST', '/api/users', { username: 'member', password: 'a long viewing pass' });
  const member = server.client();
  await member.call('POST', '/api/login', { username: 'member', password: 'a long viewing pass' });
  assert.equal((await member.call('GET', '/api/admin/folders')).status, 403);
  assert.equal((await server.client().call('GET', '/api/admin/folders')).status, 401);
});

test('the starting points are the library roots', async () => {
  const listing = (await admin.call('GET', '/api/admin/folders')).data;
  assert.equal(listing.path, null);
  assert.deepEqual(listing.folders.map((folder: { path: string }) => folder.path), [media]);
});

test('a folder lists its subfolders only, without hidden or housekeeping ones', async () => {
  const listing = (await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(media)}`)).data;
  assert.deepEqual(listing.folders.map((folder: { name: string }) => folder.name), ['Movies', 'TV']);
  assert.equal(listing.parent, null, 'no way up from a root');
  const inner = (await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(path.join(media, 'Movies'))}`)).data;
  assert.deepEqual(inner.folders.map((folder: { name: string }) => folder.name), ['Arrival (2016)']);
  assert.equal(inner.parent, media);
});

test('folders outside the roots cannot be listed, however the path is written', async () => {
  for (const target of [outside, path.join(media, '..', 'private'), path.join(media, 'Movies', '..', '..', 'private'), path.join(media, '..'), path.parse(media).root]) {
    const res = await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(target)}`);
    assert.equal(res.status, 400, target);
    assert.match(res.data.error, /outside/, target);
  }
  assert.equal((await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(path.join(media, 'notes.txt'))}`)).status, 400, 'files are not folders');
});

test('a symbolic link pointing outside the roots is neither offered nor followed', async t => {
  const link = path.join(media, 'escape');
  try {
    fs.symlinkSync(outside, link, 'dir');
  } catch {
    t.skip('this system does not allow creating symbolic links');
    return;
  }
  const listing = (await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(media)}`)).data;
  assert.ok(!listing.folders.some((folder: { name: string }) => folder.name === 'escape'));
  assert.equal((await admin.call('GET', `/api/admin/folders?path=${encodeURIComponent(link)}`)).status, 400);
});
