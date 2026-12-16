/**
 * Health, backup and restore, and push notifications.
 */
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { applyPendingRestore, inspectBackup, makeBackup, PENDING_FILE } from '../src/backup.ts';
import { allowedEndpoint, encryptPayload, makeVapidKeys, vapidHeader } from '../src/push.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let member: Client;

before(async () => {
  server = await startServer();
  const shows = path.join(server.root, 'tv');
  fs.mkdirSync(path.join(shows, 'Severance'), { recursive: true });
  fs.writeFileSync(path.join(shows, 'Severance', 'Severance - S01E01.mkv'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: shows });
  await server.app.libraries.idle();
  await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' });
  member = server.client();
  await member.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
});

after(() => server.close());

/** A request whose answer, or body, isn't JSON. */
function raw(client: Client, method: string, url: string, body?: Buffer, type?: string): Promise<Response> {
  return fetch(server.base + url, { method, headers: { cookie: client.cookie, ...(type ? { 'content-type': type } : {}) }, body: body ? new Uint8Array(body) : undefined });
}

const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

/** What a browser does with a push message: RFC 8291, from its own side. */
function decrypt(body: Buffer, browser: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + keyLength);
  const shared = browser.computeSecret(serverKey);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), serverKey]), 32);
  const key = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const sealed = body.subarray(21 + keyLength);
  const decipher = createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  assert.equal(plain.at(-1), 2, 'the one record is marked as the last');
  return plain.subarray(0, -1).toString();
}

test('a push message is encrypted so only that browser can read it', () => {
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const auth = randomBytes(16);
  const body = encryptPayload(Buffer.from('{"title":"Hi"}'), browser.getPublicKey(), auth);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(decrypt(body, browser, auth), '{"title":"Hi"}');
  const other = createECDH('prime256v1');
  other.generateKeys();
  assert.throws(() => decrypt(body, other, auth), 'another key gets nothing');
});

test('push requests are signed for the push service, and only push services are used', () => {
  const keys = makeVapidKeys();
  const header = vapidHeader('https://fcm.googleapis.com/fcm/send/abc', keys, Date.UTC(2026, 0, 1));
  const [, token, publicKey] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  assert.equal(publicKey, keys.publicKey);
  const [head, claims, signature] = token!.split('.');
  const raw = Buffer.from(keys.publicKey, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')));
  const parsed = JSON.parse(Buffer.from(claims!, 'base64url').toString());
  assert.equal(parsed.aud, 'https://fcm.googleapis.com');
  assert.match(parsed.sub, /^mailto:.+@example\.com$/, 'nothing personal goes to the push service');

  assert.ok(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.ok(allowedEndpoint('https://web.push.apple.com/abc'));
  assert.ok(!allowedEndpoint('https://192.168.1.10/abc'), 'not an address on the network');
  assert.ok(!allowedEndpoint('http://fcm.googleapis.com/abc'));
  assert.ok(!allowedEndpoint('https://fcm.googleapis.com.evil.example/abc'));
});

test('subscribing, a test message, and new episodes reach the right devices', async () => {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const push = server.app.context.push as unknown as { fetcher: typeof fetch };
  push.fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string> });
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/viewer-device', keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };

  const key = (await member.call('GET', '/api/push/key')).data;
  assert.equal(Buffer.from(key.publicKey, 'base64url').length, 65);
  assert.equal((await member.call('POST', '/api/push/subscribe', { subscription: { ...subscription, endpoint: 'https://evil.example/x' } })).status, 400);
  assert.deepEqual((await member.call('POST', '/api/push/subscribe', { subscription, topics: ['episodes'] })).data.topics, ['episodes']);
  assert.deepEqual((await member.call('POST', '/api/push/status', { endpoint: subscription.endpoint })).data.topics, ['episodes']);
  assert.equal((await member.call('POST', '/api/push/test')).data.sent, 1);
  assert.equal(sent[0]!.headers['Content-Encoding'], 'aes128gcm');

  // The viewer watched episode 1; episode 2 arrives.
  const first = (server.app.db.prepare("SELECT id FROM items WHERE kind = 'episode'").get() as { id: number }).id;
  await member.call('PUT', `/api/items/${first}/progress`, { position: 100, duration: 3000 });
  fs.writeFileSync(path.join(server.root, 'tv', 'Severance', 'Severance - S01E02.mkv'), 'x');
  server.app.libraries.scan();
  await server.app.libraries.idle();
  sent.length = 0;
  await server.app.context.push.announceEpisodes();
  assert.equal(sent.length, 1, 'one message, to the viewer');
  await server.app.context.push.announceEpisodes();
  assert.equal(sent.length, 1, 'and only once');

  await server.app.context.push.recordingFinished({ id: 1, title: 'News', subtitle: null });
  assert.equal(sent.length, 1, "the viewer didn't ask for recording messages");

  // A device that's gone is forgotten.
  push.fetcher = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
  await member.call('POST', '/api/push/test');
  assert.equal((await member.call('POST', '/api/push/status', { endpoint: subscription.endpoint })).data.topics, null);
});

test('health lists what to look at, for admins only', async () => {
  assert.equal((await member.call('GET', '/api/admin/health')).status, 403);
  const health = (await admin.call('GET', '/api/admin/health')).data;
  assert.deepEqual(health.checks.map((check: { id: string }) => check.id), ['disks', 'files', 'recordings', 'ffmpeg', 'gpu']);
  const files = health.checks.find((check: { id: string }) => check.id === 'files');
  assert.equal(files.status, 'warn', 'the test files have no readable video');
  assert.ok(files.items.length >= 1);
  assert.ok(health.checks.find((check: { id: string }) => check.id === 'disks').items.length >= 1);
});

test('a backup downloads, and a restore is checked and waits for a restart', async () => {
  const response = await raw(admin, 'GET', '/api/admin/backup');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition') ?? '', /attachment; filename="kino-backup-.+\.db"/);
  const backup = Buffer.from(await response.arrayBuffer());
  assert.equal(backup.subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal((await raw(member, 'GET', '/api/admin/backup')).status, 403);

  // The checks a restore runs, on a backup made the same way as the download.
  const file = makeBackup(server.app.db, path.join(server.root, 'backups'));
  const summary = inspectBackup(file, 999);
  assert.deepEqual([summary.users, summary.admins], [2, 1]);
  assert.throws(() => inspectBackup(file, 1), /newer Kino/);

  // Restoring something else is refused.
  const junk = await raw(admin, 'POST', '/api/admin/restore', Buffer.from('not a database at all, sorry'), 'application/x-sqlite3');
  assert.deepEqual([junk.status, (await junk.json()).error], [400, "That isn't a Kino backup."]);
  assert.equal((await raw(admin, 'POST', '/api/admin/restore', backup, 'application/octet-stream')).status, 415, 'only sent as a backup');

  const staged = await raw(admin, 'POST', '/api/admin/restore', backup, 'application/x-sqlite3');
  assert.equal(staged.status, 200);
  assert.deepEqual((await staged.json()).summary, summary, 'the download is the same backup');
  assert.ok(fs.existsSync(path.join(server.app.context.config.dataDir, PENDING_FILE)));
  assert.equal((await admin.call('GET', '/api/admin/health')).data.restorePending, true);
  assert.equal((await admin.call('DELETE', '/api/admin/restore')).status, 200);
  assert.ok(!fs.existsSync(path.join(server.app.context.config.dataDir, PENDING_FILE)), 'and can be called off');
});

test('at startup a waiting restore takes the database\'s place, keeping the old one', () => {
  const folder = fs.mkdtempSync(path.join(server.root, 'restore-'));
  const make = (file: string, marker: string) => {
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE marker (value TEXT); INSERT INTO marker VALUES ('${marker}');`);
    db.close();
  };
  make(path.join(folder, 'kino.db'), 'old');
  make(path.join(folder, PENDING_FILE), 'restored');
  assert.equal(applyPendingRestore(folder, Date.UTC(2026, 11, 1)), true);
  const read = (file: string) => {
    const db = new DatabaseSync(file);
    const value = (db.prepare('SELECT value FROM marker').get() as { value: string }).value;
    db.close();
    return value;
  };
  assert.equal(read(path.join(folder, 'kino.db')), 'restored');
  assert.equal(read(path.join(folder, 'kino-before-restore-2026-12-01T00-00-00.db')), 'old');
  assert.equal(applyPendingRestore(folder), false, 'nothing waiting, nothing done');
});
