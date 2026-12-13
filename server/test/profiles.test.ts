/**
 * Profiles on a shared device: the picker lists who signed in here, switching
 * needs no password, and a PIN keeps a profile locked on the server until it
 * is entered.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
const PASSWORDS: Record<string, string> = { owner: 'correct horse battery', anna: 'she watches old films', ben: 'he likes cartoons a lot' };

interface Profile { id: number; username: string; avatar: { color: string; emoji: string | null }; pin: boolean; active: boolean }

before(async () => {
  server = await startServer();
  admin = server.client();
  assert.equal((await admin.call('POST', '/api/setup', { username: 'owner', password: PASSWORDS.owner, setupCode: server.app.context.setupCode })).status, 201);
  for (const username of ['anna', 'ben']) assert.equal((await admin.call('POST', '/api/users', { username, password: PASSWORDS[username] })).status, 201);
});

after(() => server.close());

// Wrong PINs count against the address like wrong passwords; each test starts with a clean slate.
beforeEach(() => {
  server.app.context.loginByIp.clear('127.0.0.1');
  for (const username of Object.keys(PASSWORDS)) server.app.context.loginByUser.clear(username);
});

const signIn = async (device: Client, username: string) => assert.equal((await device.call('POST', '/api/login', { username, password: PASSWORDS[username] })).status, 200);
const profiles = async (device: Client) => (await device.call('GET', '/api/profiles')).data as Profile[];
const whoami = async (device: Client) => ((await device.call('GET', '/api/status')).data.user as { username: string } | null)?.username ?? null;
const idOf = async (device: Client, username: string) => (await profiles(device)).find(profile => profile.username === username)!.id;

/** A fresh device with `usernames` signed in, the last of them active. */
async function device(...usernames: string[]): Promise<Client> {
  const client = server.client();
  for (const username of usernames) await signIn(client, username);
  return client;
}

async function setPin(username: string, pin: string | null): Promise<void> {
  const client = await device(username);
  assert.equal((await client.call('PUT', '/api/account/pin', { password: PASSWORDS[username], pin })).status, 200);
  await client.call('POST', '/api/logout');
}

test('everyone who signs in on a device becomes a profile, and switching needs no password', async () => {
  const tv = await device('anna', 'ben');
  const list = await profiles(tv);
  assert.deepEqual(list.map(profile => [profile.username, profile.active]), [['anna', false], ['ben', true]]);
  assert.match(list[0]!.avatar.color, /^#[0-9a-f]{6}$/);
  assert.equal(await whoami(tv), 'ben');

  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: list[0]!.id })).status, 200);
  assert.equal(await whoami(tv), 'anna');
  // Another browser has none of them.
  assert.deepEqual(await profiles(server.client()), []);
});

test('signing in again replaces your profile on the device instead of adding another', async () => {
  const tv = await device('anna', 'ben');
  const oldToken = tv.jar.get('kino_device')!.split('.')[0]!;
  await signIn(tv, 'anna');
  assert.deepEqual((await profiles(tv)).map(profile => profile.username), ['ben', 'anna']);
  const stale = server.client();
  stale.jar.set('kino_session', oldToken);
  assert.equal(await whoami(stale), null, 'the older session ended');
});

test('signing out removes only your profile, and leaving keeps everyone for the picker', async () => {
  const tv = await device('anna', 'ben');
  assert.equal((await tv.call('POST', '/api/logout')).status, 200);
  assert.equal(await whoami(tv), null);
  assert.deepEqual((await profiles(tv)).map(profile => profile.username), ['anna']);

  await signIn(tv, 'ben');
  assert.equal((await tv.call('POST', '/api/profiles/leave')).status, 200);
  assert.equal(await whoami(tv), null);
  assert.deepEqual((await profiles(tv)).map(profile => [profile.username, profile.active]), [['anna', false], ['ben', false]]);
});

test('a profile can be removed from the device, which ends its session there', async () => {
  const tv = await device('anna', 'ben');
  const anna = await idOf(tv, 'anna');
  const annaToken = tv.jar.get('kino_device')!.split('.')[0]!;
  assert.equal((await tv.call('DELETE', `/api/profiles/${anna}`)).status, 200);
  assert.deepEqual((await profiles(tv)).map(profile => profile.username), ['ben']);
  assert.equal(await whoami(tv), 'ben');
  const stolen = server.client();
  stolen.jar.set('kino_session', annaToken);
  assert.equal(await whoami(stolen), null);
});

test('only profiles remembered on this device can be switched to', async () => {
  const tv = await device('anna');
  const other = await device('ben');
  const ben = await idOf(other, 'ben');
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: ben })).status, 404);
  // A made-up token in the device cookie is ignored.
  tv.jar.set('kino_device', `${tv.jar.get('kino_device')}.${'x'.repeat(43)}`);
  assert.deepEqual((await profiles(tv)).map(profile => profile.username), ['anna']);
  assert.equal(tv.jar.get('kino_device')!.split('.').length, 1);
});

test('a PIN needs the password to set, and must be 4 to 8 digits', async () => {
  const phone = await device('anna');
  assert.equal((await phone.call('PUT', '/api/account/pin', { password: 'wrong password!', pin: '1234' })).status, 403);
  for (const pin of ['123', '123456789', 'abcd', 1234]) assert.equal((await phone.call('PUT', '/api/account/pin', { password: PASSWORDS.anna, pin })).status, 400, String(pin));
});

test('a PIN locks the profile on the server until it is entered', async () => {
  await setPin('anna', '2468');
  const tv = await device('anna', 'ben');
  const anna = (await profiles(tv)).find(profile => profile.username === 'anna')!;
  assert.equal(anna.pin, true);
  const annaToken = tv.jar.get('kino_device')!.split('.')[0]!;

  // Ben signing in after Anna left her session open: it locks the moment someone switches.
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: await idOf(tv, 'ben') })).status, 200);
  const stolen = server.client();
  stolen.jar.set('kino_session', annaToken);
  assert.equal(await whoami(stolen), null, 'a locked session signs nobody in, even with its token');

  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna.id })).status, 401);
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna.id, pin: '1111' })).status, 401);
  assert.equal(await whoami(tv), 'ben');
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna.id, pin: '2468' })).status, 200);
  assert.equal(await whoami(tv), 'anna');
  assert.equal(await whoami(stolen), 'anna', 'the PIN unlocked the session itself');

  // Leaving locks it again.
  await tv.call('POST', '/api/profiles/leave');
  assert.equal(await whoami(stolen), null);
  await setPin('anna', null);
});

test('five wrong PINs end the session; the password brings the profile back', async () => {
  await setPin('anna', '2468');
  const tv = await device('anna', 'ben');
  const anna = await idOf(tv, 'anna');
  await tv.call('POST', '/api/profiles/leave');
  for (let attempt = 1; attempt <= 4; attempt++) assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna, pin: '0000' })).status, 401);
  const last = await tv.call('POST', '/api/profiles/switch', { userId: anna, pin: '0000' });
  assert.equal(last.status, 401);
  assert.match(last.data.error, /password/);
  assert.deepEqual((await profiles(tv)).map(profile => profile.username), ['ben']);
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna, pin: '2468' })).status, 404);

  const events = (await admin.call('GET', '/api/admin/events')).data as { type: string }[];
  assert.ok(events.filter(event => event.type === 'pin_failed').length >= 5);
  await setPin('anna', null);
});

test('removing the PIN unlocks the profile everywhere', async () => {
  await setPin('anna', '2468');
  const tv = await device('anna', 'ben');
  const anna = await idOf(tv, 'anna');
  await setPin('anna', null);
  assert.equal((await tv.call('POST', '/api/profiles/switch', { userId: anna })).status, 200);
  assert.equal(await whoami(tv), 'anna');
});

test('avatars are chosen from the offered colors and pictures', async () => {
  const phone = await device('ben');
  const saved = await phone.call('PUT', '/api/account/avatar', { color: '#30a46c', emoji: '🦊' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.avatar, { color: '#30a46c', emoji: '🦊' });
  assert.deepEqual((await phone.call('GET', '/api/status')).data.user.avatar, { color: '#30a46c', emoji: '🦊' });
  for (const avatar of [{ color: '#123456', emoji: null }, { color: '#30a46c', emoji: '<script>' }, { color: '#30a46c' }]) {
    assert.equal((await phone.call('PUT', '/api/account/avatar', avatar)).status, 400, JSON.stringify(avatar));
  }
  assert.equal((await server.client().call('PUT', '/api/account/avatar', { color: '#30a46c', emoji: null })).status, 401);
});
