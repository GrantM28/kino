/**
 * Responses are compressed for clients that ask, files the client already has
 * get a 304, and video byte ranges are never compressed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { acceptedEncoding, sendFile, sendJson } from '../src/http.ts';

async function withServer(handler: http.RequestListener, run: (port: number) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    server.close();
  }
}

/** A raw GET, so the body comes back as sent rather than decoded by fetch. */
function get(port: number, file: string, headers: http.OutgoingHttpHeaders): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: file, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('the best encoding the client accepts is chosen', () => {
  const request = (value: string) => ({ headers: { 'accept-encoding': value } }) as unknown as http.IncomingMessage;
  assert.equal(acceptedEncoding(request('gzip, deflate, br')), 'br');
  assert.equal(acceptedEncoding(request('gzip')), 'gzip');
  assert.equal(acceptedEncoding(request('br;q=0, gzip')), 'gzip');
  assert.equal(acceptedEncoding(request('identity')), null);
});

test('large JSON is compressed, small JSON is not', async () => {
  const big = { items: Array.from({ length: 500 }, (_, index) => ({ id: index, title: `Title ${index}` })) };
  await withServer((req, res) => sendJson(res, 200, req.url === '/big' ? big : { ok: true }), async port => {
    const compressed = await get(port, '/big', { 'accept-encoding': 'br, gzip' });
    assert.equal(compressed.headers['content-encoding'], 'br');
    assert.equal(Number(compressed.headers['content-length']), compressed.body.length);
    assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(compressed.body).toString()), big);
    const gzip = await get(port, '/big', { 'accept-encoding': 'gzip' });
    assert.deepEqual(JSON.parse(zlib.gunzipSync(gzip.body).toString()), big);
    const plain = await get(port, '/big', {});
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(plain.body.toString()), big);
    const small = await get(port, '/small', { 'accept-encoding': 'br' });
    assert.equal(small.headers['content-encoding'], undefined);
  });
});

test('text files are compressed, ranges are not, and an unchanged file gets a 304', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-compress-'));
  const script = path.join(dir, 'app.js');
  fs.writeFileSync(script, 'console.log("kino");\n'.repeat(400));
  await withServer((req, res) => void sendFile(req, res, script, 'public, max-age=60'), async port => {
    const compressed = await get(port, '/app.js', { 'accept-encoding': 'gzip' });
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(compressed.body).toString(), fs.readFileSync(script, 'utf8'));
    const again = await get(port, '/app.js', { 'accept-encoding': 'gzip' });
    assert.deepEqual(again.body, compressed.body, 'the compressed copy is reused');
    const range = await get(port, '/app.js', { 'accept-encoding': 'gzip', range: 'bytes=0-9' });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-encoding'], undefined);
    assert.equal(range.body.toString(), 'console.lo');
    const cached = await get(port, '/app.js', { 'if-modified-since': String(compressed.headers['last-modified']) });
    assert.equal(cached.status, 304);
    assert.equal(cached.body.length, 0);
    const stale = await get(port, '/app.js', { 'if-modified-since': new Date(0).toUTCString() });
    assert.equal(stale.status, 200);
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
