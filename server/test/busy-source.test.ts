/**
 * A metadata source that turns Kino away (rate limited) delays a title by
 * minutes, not until the next hourly scan: the lookup is put off, then tried
 * again on its own. Stand-in services only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

const realFetch = globalThis.fetch;
let busy = true;
let refusals = 0;

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'www.wikidata.org' && url.searchParams.get('action') === 'wbsearchentities') {
      return Response.json({ search: [{ id: 'Q20', label: 'Arrival', description: '2016 film by Denis Villeneuve' }] });
    }
    if (url.hostname === 'www.wikidata.org' && url.pathname === '/wiki/Special:EntityData/Q20.json') {
      if (busy) {
        refusals++;
        return new Response('Too many requests', { status: 429, headers: { 'retry-after': '1' } });
      }
      return Response.json({ entities: { Q20: { labels: { en: { value: 'Arrival' } }, claims: { P577: [{ mainsnak: { datavalue: { value: { time: '+2016-11-11T00:00:00Z' } } } }] } } } });
    }
    if (url.hostname === 'query.wikidata.org') return Response.json({ results: { bindings: [] } });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
});

let server: TestServer;
let admin: Client;

before(async () => {
  server = await startServer({ METADATA_SOURCES: 'wikidata' });
  server.app.libraries.retryDelayMs = 200;
  const movies = path.join(server.root, 'movies');
  fs.mkdirSync(path.join(movies, 'Arrival (2016)'), { recursive: true });
  fs.writeFileSync(path.join(movies, 'Arrival (2016)', 'Arrival (2016).mkv'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
});

test('a rate-limited lookup is retried a few times, then put off and picked up again on its own', async () => {
  assert.equal(refusals, 4, 'one request and three retries');
  const pending = server.app.context.db.prepare("SELECT metadata_checked_at FROM items WHERE kind = 'movie'").get() as { metadata_checked_at: number | null };
  assert.equal(pending.metadata_checked_at, null, 'not marked checked, so it is not forgotten');

  busy = false;
  const deadline = Date.now() + 5000;
  const source = () => (server.app.context.db.prepare("SELECT metadata_source FROM items WHERE kind = 'movie'").get() as { metadata_source: string | null }).metadata_source;
  while (Date.now() < deadline && !source()) {
    await new Promise(resolve => setTimeout(resolve, 100));
    await server.app.libraries.idle();
  }
  const item = server.app.context.db.prepare("SELECT metadata_source, metadata_id FROM items WHERE kind = 'movie'").get() as { metadata_source: string | null; metadata_id: string | null };
  assert.deepEqual({ ...item }, { metadata_source: 'wikidata', metadata_id: 'Q20' });
});
