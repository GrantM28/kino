/** Server settings in the web app: API keys checked before saving, never sent back, environment variables winning. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { ServerSettings } from '../src/settings.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
const GOOD_TMDB = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const GOOD_SUBS = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa012345';
const checked: string[] = [];

let server: TestServer;
let admin: Client;
let viewer: Client;

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/configuration') {
      checked.push('tmdb');
      return url.searchParams.get('api_key') === GOOD_TMDB ? Response.json({ images: {} }) : new Response('{}', { status: 401 });
    }
    if (url.hostname === 'api.opensubtitles.com' && url.pathname === '/api/v1/infos/formats') {
      checked.push('opensubtitles');
      return new Headers(init?.headers).get('Api-Key') === GOOD_SUBS ? Response.json({ data: {} }) : new Response('{}', { status: 403 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  // Unset, so the web app may change them.
  server = await startServer({ METADATA_SOURCES: '', SCAN_INTERVAL_MINUTES: '' });
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('only admins see or change server settings', async () => {
  assert.equal((await viewer.call('GET', '/api/admin/settings')).status, 403);
  assert.equal((await viewer.call('PUT', '/api/admin/settings', { scanIntervalMinutes: 5 })).status, 403);
});

test('a rejected or malformed TMDB key is not saved', async () => {
  let { status, data } = await admin.call('PUT', '/api/admin/settings', { tmdbKey: 'not a key' });
  assert.equal(status, 400);
  ({ status, data } = await admin.call('PUT', '/api/admin/settings', { tmdbKey: 'ffffffffffffffffffffffffffffffff' }));
  assert.equal(status, 400);
  assert.match(data.error, /TMDB rejected this key/);
  ({ data } = await admin.call('GET', '/api/admin/settings'));
  assert.deepEqual(data.settings.tmdbKey.value, { set: false, last4: null });
});

test('a working TMDB key is saved, starts being used at once, and never comes back whole', async () => {
  assert.equal((await admin.call('POST', '/api/admin/settings/check', { name: 'tmdbKey', key: GOOD_TMDB })).status, 200);
  const { status, data } = await admin.call('PUT', '/api/admin/settings', { tmdbKey: GOOD_TMDB });
  assert.equal(status, 200);
  assert.deepEqual(data.settings.tmdbKey.value, { set: true, last4: '8f90' });
  assert.equal(JSON.stringify(data).includes(GOOD_TMDB), false);
  assert.deepEqual(data.metadataSources.map((source: { name: string }) => source.name), ['tmdb', 'tvmaze', 'wikidata']);
  // The saved key checks out too, and the change is in the security log without the key.
  assert.equal((await admin.call('POST', '/api/admin/settings/check', { name: 'tmdbKey' })).status, 200);
  const events = (await admin.call('GET', '/api/admin/events')).data as { type: string; detail: string }[];
  assert.equal(events[0]!.type, 'settings_changed');
  assert.equal(events[0]!.detail, 'tmdbKey');
});

test('saved settings are read back after a restart', () => {
  const config = loadConfig({ DATA_DIR: server.app.context.config.dataDir });
  new ServerSettings(server.app.context.db, config).load();
  assert.equal(config.tmdbKey, GOOD_TMDB);
});

test('an OpenSubtitles key turns subtitle search on', async () => {
  assert.equal((await admin.call('PUT', '/api/admin/settings', { openSubtitlesKey: 'ffffffffffffffffffffffffffffffff' })).status, 400);
  const { data } = await admin.call('PUT', '/api/admin/settings', { openSubtitlesKey: GOOD_SUBS });
  assert.equal(data.openSubtitles.available, true);
  // Removing it turns search off again, with no check needed.
  const before = checked.length;
  const cleared = await admin.call('PUT', '/api/admin/settings', { openSubtitlesKey: null });
  assert.equal(cleared.data.openSubtitles.available, false);
  assert.equal(checked.length, before);
});

test('sources, schedule and background jobs are checked and applied', async () => {
  assert.equal((await admin.call('PUT', '/api/admin/settings', { metadataSources: ['imdb'] })).status, 400);
  assert.equal((await admin.call('PUT', '/api/admin/settings', { scanIntervalMinutes: -1 })).status, 400);
  assert.equal((await admin.call('PUT', '/api/admin/settings', { maxTranscodes: 99 })).status, 400);
  assert.equal((await admin.call('PUT', '/api/admin/settings', { detectIntros: 'yes' })).status, 400);
  const { status, data } = await admin.call('PUT', '/api/admin/settings', { metadataSources: ['wikidata', 'tmdb'], scanIntervalMinutes: 30, maxTranscodes: 1, detectIntros: false, trickplay: false });
  assert.equal(status, 200);
  assert.deepEqual(data.metadataSources.map((source: { name: string }) => source.name), ['wikidata', 'tmdb']);
  const { config } = server.app.context;
  assert.deepEqual([config.scanIntervalMinutes, config.maxTranscodes, config.detectIntros, config.trickplay], [30, 1, false, false]);
  assert.equal(server.app.context.markers.activity().enabled, false);
  assert.equal(server.app.context.trickplay.activity().enabled, false);
});

test('a setting fixed by an environment variable is shown as locked and left alone', async () => {
  const locked = await startServer({ TMDB_API_KEY: GOOD_TMDB, SCAN_INTERVAL_MINUTES: '15' });
  try {
    const owner = locked.client();
    await owner.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: locked.app.context.setupCode });
    const { data } = await owner.call('GET', '/api/admin/settings');
    assert.deepEqual([data.settings.tmdbKey.locked, data.settings.tmdbKey.env, data.settings.scanIntervalMinutes.locked], [true, 'TMDB_API_KEY', true]);
    const refused = await owner.call('PUT', '/api/admin/settings', { scanIntervalMinutes: 5 });
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /SCAN_INTERVAL_MINUTES is set in the container/);
  } finally {
    await locked.close();
  }
});
