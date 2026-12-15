/** The live list of players behind the dashboard's Now playing, and the commands it carries. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeClient, GONE_AFTER_MS, playerId, streamId, Viewers } from '../src/viewers.ts';

const report = (player: string, extra: Partial<Parameters<Viewers['report']>[0]> = {}) => ({
  player, userId: 1, username: 'sam', itemId: 7, position: 60, duration: 3600, paused: false, client: 'Firefox on Windows', address: '10.0.0.5', stream: null, ...extra,
});

test('players are listed while they report, and drop off once they stop', () => {
  const viewers = new Viewers();
  viewers.report(report('aaaa-1111'), 1000);
  viewers.report(report('bbbb-2222', { userId: 2, username: 'kim' }), 2000);
  assert.deepEqual(viewers.active(3000).map(viewer => viewer.username), ['sam', 'kim']);
  viewers.report(report('aaaa-1111', { position: 70, paused: true }), 4000);
  const sam = viewers.get('aaaa-1111')!;
  assert.equal(sam.position, 70);
  assert.equal(sam.paused, true);
  assert.equal(sam.startedAt, 1000, 'still the same viewing');
  assert.deepEqual(viewers.active(2000 + GONE_AFTER_MS + 1).map(viewer => viewer.username), ['sam']);
});

test('a message reaches the player once; a stop also takes it off the list', () => {
  const viewers = new Viewers();
  viewers.report(report('aaaa-1111'), 1000);
  assert.equal(viewers.send('aaaa-1111', { kind: 'message', text: '  Dinner is ready ', from: 'admin' }, 2000), true);
  assert.deepEqual(viewers.report(report('aaaa-1111'), 3000), { kind: 'message', text: 'Dinner is ready', from: 'admin' });
  assert.equal(viewers.report(report('aaaa-1111'), 4000), null);

  viewers.send('aaaa-1111', { kind: 'stop', text: 'Bedtime', from: 'admin' }, 5000);
  assert.equal(viewers.stopping('aaaa-1111'), true);
  // A message sent after the stop doesn't replace it.
  viewers.send('aaaa-1111', { kind: 'message', text: 'hi', from: 'admin' }, 5500);
  assert.equal(viewers.report(report('aaaa-1111'), 6000)?.kind, 'stop');
  assert.equal(viewers.get('aaaa-1111'), null);
});

test('commands go only to players still watching, and a player id stays with its account', () => {
  const viewers = new Viewers();
  assert.equal(viewers.send('nobody-here', { kind: 'stop', text: '', from: 'admin' }), false);
  viewers.report(report('aaaa-1111'), 1000);
  assert.equal(viewers.send('aaaa-1111', { kind: 'stop', text: '', from: 'admin' }, 1000 + GONE_AFTER_MS + 1), false);

  viewers.report(report('cccc-3333'), 1000);
  viewers.send('cccc-3333', { kind: 'message', text: 'for sam', from: 'admin' }, 1500);
  assert.equal(viewers.report(report('cccc-3333', { userId: 9, username: 'eve' }), 2000), null, "another account can't collect sam's commands");
  assert.equal(viewers.get('cccc-3333')?.username, 'sam');
});

test('clients are named from the user agent', () => {
  assert.equal(describeClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'), 'Firefox on Windows');
  assert.equal(describeClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), 'Edge on Windows');
  assert.equal(describeClient('KinoApp/0.9.2 (Fire TV)'), 'Kino for Fire TV');
  assert.equal(describeClient('KinoApp/0.9.2 (Apple TV)'), 'Kino for Apple TV');
  assert.equal(describeClient('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(describeClient('Mozilla/5.0 (Linux; Android 12; BRAVIA 4K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 KinoTV/0.9.1'), 'Kino for Android TV');
  assert.equal(describeClient(undefined), 'A browser');
});

test('player and stream ids are checked before use', () => {
  assert.equal(playerId('ab12cd34-ef56gh78'), 'ab12cd34-ef56gh78');
  assert.equal(playerId('short'), null);
  assert.equal(playerId('../../etc'), null);
  assert.equal(playerId(42), null);
  assert.equal(streamId('fe8a5f3fd2a6accb7ceba2a06c4ebbac'), 'fe8a5f3fd2a6accb7ceba2a06c4ebbac');
  assert.equal(streamId('not a session'), null);
});
