/**
 * Metadata requests ride out short rate limits and server errors, which free
 * services such as Wikimedia's return under bursts, but give up after a few
 * tries so a scan never hangs on a service that is down.
 */
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { getJson, NetworkError, retryTiming } from '../src/providers/types.ts';

before(() => {
  retryTiming.gapMs = 0;
});

const realFetch = globalThis.fetch;
const realDelay = retryTiming.delayMs;
afterEach(() => {
  globalThis.fetch = realFetch;
  retryTiming.delayMs = realDelay;
  retryTiming.gapMs = 0;
});

function serve(responses: (() => Response)[]): { calls: () => number; waits: number[] } {
  let calls = 0;
  const waits: number[] = [];
  globalThis.fetch = (async () => responses[Math.min(calls++, responses.length - 1)]!()) as typeof fetch;
  retryTiming.delayMs = (attempt, retryAfter) => {
    waits.push(realDelay(attempt, retryAfter));
    return 0;
  };
  return { calls: () => calls, waits };
}

test('a rate limit is waited out, honouring Retry-After', async () => {
  const server = serve([() => new Response('slow down', { status: 429, headers: { 'retry-after': '3' } }), () => Response.json({ ok: true })]);
  assert.deepEqual(await getJson('https://example.org/data'), { ok: true });
  assert.equal(server.calls(), 2);
  assert.deepEqual(server.waits, [3000]);
});

test('a service that stays down fails as transient after four tries, with growing waits', async () => {
  const server = serve([() => new Response('busy', { status: 503 })]);
  await assert.rejects(getJson('https://example.org/data'), NetworkError);
  assert.equal(server.calls(), 4);
  assert.deepEqual(server.waits, [1000, 2000, 4000]);
});

test('requests to one host are spaced out; other hosts are not held up', async () => {
  retryTiming.gapMs = 200;
  const times: Record<string, number[]> = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const host = new URL(String(input)).hostname;
    (times[host] ??= []).push(performance.now());
    return Response.json({});
  }) as typeof fetch;
  const start = performance.now();
  await Promise.all([1, 2, 3].map(n => getJson(`https://paced.example/${n}`)).concat(getJson('https://other.example/1')));
  const paced = times['paced.example']!;
  assert.ok(paced[2]! - paced[0]! >= 380 && paced[1]! - paced[0]! >= 150, `gaps: ${paced.map(at => Math.round(at - start)).join(', ')}`);
  assert.ok(times['other.example']![0]! < paced[1]!, 'a different host does not wait its turn behind them');
});

test('a long Retry-After is capped, and other errors are not retried', async () => {
  assert.equal(realDelay(0, '600'), 15_000);
  const server = serve([() => new Response('no', { status: 403 })]);
  await assert.rejects(getJson('https://example.org/data'), (error: Error) => !(error instanceof NetworkError));
  assert.equal(server.calls(), 1);
  serve([() => new Response('gone', { status: 404 })]);
  assert.equal(await getJson('https://example.org/data'), null);
});
