/**
 * The security properties SECURITY.md promises, each checked against a real
 * server over HTTP.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { codeAt, currentStep } from '../src/totp.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
const ADMIN_PASSWORD = 'correct horse battery';

before(async () => {
  server = await startServer();
  admin = server.client();
  const setup = await admin.call('POST', '/api/setup', { username: 'owner', password: ADMIN_PASSWORD, setupCode: server.app.context.setupCode });
  assert.equal(setup.status, 201);
});

after(() => server.close());

test('setup needs the code from the server log and cannot be repeated', async () => {
  assert.equal(server.app.context.setupCode, null);
  const again = await server.client().call('POST', '/api/setup', { username: 'intruder', password: 'some long password', setupCode: 'X' });
  assert.equal(again.status, 409);
});

test('every response carries the security headers', async () => {
  const res = await server.client().call('GET', '/api/status');
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'.*frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
});

test('cross-site writes are refused however the browser labels them', async () => {
  assert.equal((await admin.call('PUT', '/api/account/preferences', { theme: 'oled' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await admin.call('PUT', '/api/account/preferences', { theme: 'oled' }, { origin: 'null' })).status, 403);
  assert.equal((await admin.call('PUT', '/api/account/preferences', { theme: 'oled' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await admin.call('PUT', '/api/account/preferences', { theme: 'oled' }, { 'content-type': 'text/plain' })).status, 415);
});

test('weak passwords are refused', async () => {
  for (const password of ['short', 'password123', 'aaaaaaaaaaaa', 'newuser-is-me']) {
    const res = await admin.call('POST', '/api/users', { username: 'newuser', password });
    assert.equal(res.status, 400, password);
  }
});

test('repeated wrong passwords from one address are blocked, and the block is logged', async () => {
  const attacker = server.client();
  for (let attempt = 0; attempt < 10; attempt++) assert.equal((await attacker.call('POST', '/api/login', { username: `nobody${attempt}`, password: 'wrong password!' })).status, 401);
  const blocked = await attacker.call('POST', '/api/login', { username: 'owner', password: ADMIN_PASSWORD });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  server.app.context.loginByIp.clear('127.0.0.1');
  const events = (await admin.call('GET', '/api/admin/events')).data as { type: string }[];
  assert.ok(events.some(event => event.type === 'login_blocked'));
  assert.ok(events.some(event => event.type === 'login_failed'));
});

test('ordinary users cannot reach admin routes or see library folders', async () => {
  assert.equal((await admin.call('POST', '/api/users', { username: 'viewer', password: 'a long viewing pass' })).status, 201);
  const viewer = server.client();
  assert.equal((await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' })).status, 200);
  for (const [method, url] of [['GET', '/api/users'], ['GET', '/api/admin/events'], ['GET', '/api/admin/activity'], ['POST', '/api/libraries'], ['DELETE', '/api/users/1']] as const) {
    assert.equal((await viewer.call(method, url)).status, 403, `${method} ${url}`);
  }
  assert.equal((await server.client().call('GET', '/api/users')).status, 401);
});

test('the last admin cannot be removed or demoted', async () => {
  const users = (await admin.call('GET', '/api/users')).data as { id: number; username: string }[];
  const owner = users.find(user => user.username === 'owner')!;
  assert.equal((await admin.call('PATCH', `/api/users/${owner.id}`, { isAdmin: false })).status, 400);
  assert.equal((await admin.call('DELETE', `/api/users/${owner.id}`)).status, 400);
});

test('a role change signs the user out everywhere', async () => {
  const viewer = server.client();
  await viewer.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
  const id = ((await admin.call('GET', '/api/users')).data as { id: number; username: string }[]).find(user => user.username === 'viewer')!.id;
  assert.equal((await admin.call('PATCH', `/api/users/${id}`, { isAdmin: true })).status, 200);
  assert.equal((await viewer.call('GET', '/api/home')).status, 401);
  await admin.call('PATCH', `/api/users/${id}`, { isAdmin: false });
});

test('changing your password needs the old one and ends your other sessions', async () => {
  const phone = server.client();
  await phone.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
  const laptop = server.client();
  await laptop.call('POST', '/api/login', { username: 'viewer', password: 'a long viewing pass' });
  assert.equal((await laptop.call('PUT', '/api/account/password', { currentPassword: 'not it at all', newPassword: 'a new viewing pass' })).status, 403);
  assert.equal((await laptop.call('PUT', '/api/account/password', { currentPassword: 'a long viewing pass', newPassword: 'a new viewing pass' })).status, 200);
  assert.equal((await phone.call('GET', '/api/home')).status, 401);
  assert.equal((await laptop.call('GET', '/api/home')).status, 200);
});

test('you can list your sessions and end one', async () => {
  const other = server.client();
  await other.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' });
  const me = server.client();
  await me.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' });
  const sessions = (await me.call('GET', '/api/account/sessions')).data as { id: string; current: boolean }[];
  assert.ok(sessions.length >= 2);
  const target = sessions.find(session => !session.current)!;
  assert.equal((await me.call('DELETE', `/api/account/sessions/${target.id}`)).status, 200);
  assert.equal((await me.call('DELETE', '/api/account/sessions/not-a-real-id')).status, 404);
  assert.equal((await me.call('POST', '/api/account/sessions/revoke-others')).status, 200);
  assert.equal((await other.call('GET', '/api/home')).status, 401);
});

test('two-factor sign-in: enrollment, codes, replay protection, and recovery codes', async () => {
  const user = server.client();
  await user.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' });
  assert.equal((await user.call('POST', '/api/account/two-factor/start', { password: 'wrong' })).status, 403);
  const start = await user.call('POST', '/api/account/two-factor/start', { password: 'a new viewing pass' });
  assert.equal(start.status, 200);
  assert.match(start.data.uri, /^otpauth:\/\/totp\/Kino:viewer\?secret=/);
  const secret = start.data.secret as string;
  assert.equal((await user.call('POST', '/api/account/two-factor/confirm', { code: '000000' })).status, 400);
  // Pin the step used to enroll: on a slow machine the 30-second window can roll over mid-test.
  const enrollStep = currentStep();
  const confirmed = await user.call('POST', '/api/account/two-factor/confirm', { code: codeAt(secret, enrollStep) });
  assert.equal(confirmed.status, 200);
  const recovery = confirmed.data.recoveryCodes as string[];
  assert.equal(recovery.length, 10);

  // The password alone no longer signs in.
  const fresh = server.client();
  const first = await fresh.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' });
  assert.equal(first.data.twoFactorRequired, true);
  assert.equal(fresh.cookie, '');
  assert.equal((await fresh.call('POST', '/api/login/two-factor', { ticket: first.data.ticket, code: '123456' })).status, 401);
  // The code used to confirm enrollment cannot be replayed; the next one works.
  assert.equal((await fresh.call('POST', '/api/login/two-factor', { ticket: first.data.ticket, code: codeAt(secret, enrollStep) })).status, 401);
  const ok = await fresh.call('POST', '/api/login/two-factor', { ticket: first.data.ticket, code: codeAt(secret, enrollStep + 1) });
  assert.equal(ok.status, 200);
  assert.ok(fresh.cookie);

  // A recovery code works once.
  const viaRecovery = server.client();
  const ticket = (await viaRecovery.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' })).data.ticket;
  assert.equal((await viaRecovery.call('POST', '/api/login/two-factor', { ticket, code: recovery[0] })).status, 200);
  const reuse = server.client();
  const ticket2 = (await reuse.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' })).data.ticket;
  assert.equal((await reuse.call('POST', '/api/login/two-factor', { ticket: ticket2, code: recovery[0] })).status, 401);

  // Five wrong codes burn the ticket.
  const guesser = server.client();
  const ticket3 = (await guesser.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' })).data.ticket;
  for (let attempt = 0; attempt < 5; attempt++) await guesser.call('POST', '/api/login/two-factor', { ticket: ticket3, code: '000000' });
  assert.equal((await guesser.call('POST', '/api/login/two-factor', { ticket: ticket3, code: codeAt(secret, currentStep() + 2) })).status, 401);
  server.app.context.loginByIp.clear('127.0.0.1');
  server.app.context.loginByUser.clear('viewer');

  // An admin can reset it for a user who lost their phone.
  const id = ((await admin.call('GET', '/api/users')).data as { id: number; username: string; twoFactor: boolean }[]).find(u => u.username === 'viewer')!;
  assert.equal(id.twoFactor, true);
  assert.equal((await admin.call('PATCH', `/api/users/${id.id}`, { resetTwoFactor: true })).data.twoFactor, false);
});

test('preferences keep only known keys with valid values', async () => {
  const saved = await admin.call('PUT', '/api/account/preferences', { theme: 'oled', accent: '#FF0000', cardSize: 'huge', homeRows: ['recentMovies', 'evil', 'recentMovies'], admin: true });
  assert.equal(saved.data.theme, 'oled');
  assert.equal(saved.data.accent, '#ff0000');
  assert.equal(saved.data.cardSize, 'medium');
  assert.deepEqual(saved.data.homeRows, ['recentMovies']);
  assert.equal('admin' in saved.data, false);
  assert.equal((await admin.call('PUT', '/api/account/preferences', { accent: 'red; background:url(x)' })).data.accent, '#ff0000');
});

test('playback sessions belong to the user who started them', async () => {
  const other = server.client();
  await other.call('POST', '/api/login', { username: 'viewer', password: 'a new viewing pass' });
  const res = await other.call('GET', `/api/transcode/${'a'.repeat(32)}/main.m3u8`);
  assert.equal(res.status, 404);
  assert.equal((await other.call('GET', '/api/transcode/../../etc/seg1.ts')).status, 404);
});
