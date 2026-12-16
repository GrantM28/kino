/**
 * Kids mode, screen time, and each profile's watch history and stats.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { dayOf, Family, inBedtime } from '../src/family.ts';
import { type Client, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
let admin: Client;
let kid: Client;
let kidId: number;
let movie: number;

before(async () => {
  server = await startServer();
  const movies = path.join(server.root, 'movies');
  fs.mkdirSync(movies, { recursive: true });
  fs.writeFileSync(path.join(movies, 'Up (2009).mp4'), 'x');
  admin = server.client();
  await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
  await admin.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
  await server.app.libraries.idle();
  movie = (server.app.db.prepare("SELECT id FROM items WHERE kind = 'movie'").get() as { id: number }).id;
  kidId = (await admin.call('POST', '/api/users', { username: 'kiddo', password: 'a long kid password' })).data.id;
  kid = server.client();
  await kid.call('POST', '/api/login', { username: 'kiddo', password: 'a long kid password' });
});

after(() => server.close());

test('bedtimes can run past midnight', () => {
  const at = (hours: number, minutes = 0) => new Date(2026, 0, 5, hours, minutes).getTime();
  assert.equal(inBedtime('20:30-07:00', at(21)), true);
  assert.equal(inBedtime('20:30-07:00', at(6, 59)), true);
  assert.equal(inBedtime('20:30-07:00', at(7)), false);
  assert.equal(inBedtime('20:30-07:00', at(12)), false);
  assert.equal(inBedtime('13:00-15:00', at(14)), true);
  assert.equal(inBedtime(null, at(14)), false);
});

test('only the time between reports while playing counts, at most a minute at a time', () => {
  let now = new Date(2026, 0, 5, 10).getTime();
  const family = new Family(server.app.db, () => now);
  family.record(kidId, movie, true);
  now += 30_000;
  family.record(kidId, movie, true);
  now += 10 * 60_000;
  family.record(kidId, movie, true);
  now += 20_000;
  family.record(kidId, movie, false);
  const row = server.app.db.prepare('SELECT seconds FROM watch_log WHERE user_id = ? AND day = ?').get(kidId, dayOf(now)) as { seconds: number };
  assert.equal(row.seconds, 30 + 60, 'a long gap counts as a minute, and paused time not at all');
  server.app.db.prepare('DELETE FROM watch_log').run();
});

test('an admin sets kids mode and screen time; the kid gets no Live TV and is stopped when time is up', async () => {
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { dailyMinutes: 5 })).status, 200);
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { dailyMinutes: 2 })).status, 400, 'at least five minutes');
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { dailyMinutes: 3000 })).status, 400);
  assert.equal((await admin.call('PATCH', `/api/users/${kidId}`, { bedtime: 'after dinner' })).status, 400);
  const updated = (await admin.call('PATCH', `/api/users/${kidId}`, { kids: true })).data;
  assert.deepEqual([updated.kids, updated.dailyMinutes, updated.bedtime], [true, 5, null]);
  assert.equal((await admin.call('PATCH', `/api/users/1`, { kids: true })).status, 400, "an admin can't be a kid");

  const me = (await kid.call('GET', '/api/status')).data.user;
  assert.equal(me.kids, true, 'the kid sees it, so the apps can simplify');
  assert.equal((await kid.call('GET', '/api/live/channels')).status, 403, 'no Live TV in kids mode');

  let time = (await kid.call('GET', '/api/account/screen-time')).data;
  assert.deepEqual([time.remainingMinutes, time.blocked], [5, null]);
  assert.equal((await kid.call('POST', `/api/items/${movie}/playback`, { capabilities: {} })).status, 200);

  // Five minutes of watching.
  server.app.db.prepare('INSERT INTO watch_log (user_id, item_id, day, seconds) VALUES (?, ?, ?, 305)').run(kidId, movie, dayOf(Date.now()));
  const report = (await kid.call('PUT', `/api/items/${movie}/progress`, { position: 305, duration: 6000 })).data;
  assert.match(report.timeUp, /all the watching for today/, 'the player is told to stop');
  const refused = await kid.call('POST', `/api/items/${movie}/playback`, { capabilities: {} });
  assert.deepEqual([refused.status, refused.data.error], [403, "That's all the watching for today."]);
  time = (await kid.call('GET', '/api/account/screen-time')).data;
  assert.deepEqual([time.remainingMinutes, time.blocked], [0, 'daily']);

  await admin.call('PATCH', `/api/users/${kidId}`, { dailyMinutes: null });
  assert.equal((await kid.call('POST', `/api/items/${movie}/playback`, { capabilities: {} })).status, 200, 'lifting the limit lets it play again');
});

test('each profile sees its own history and stats, and an admin can see anyone\'s', async () => {
  const history = (await kid.call('GET', '/api/account/history')).data;
  assert.deepEqual(history.map((entry: { item: { title: string } }) => entry.item.title), ['Up']);
  const stats = (await kid.call('GET', '/api/account/stats')).data;
  assert.ok(stats.todaySeconds >= 305 && stats.weekSeconds >= stats.todaySeconds);
  assert.equal(stats.days.length, 14);
  assert.equal(stats.top[0].title, 'Up');
  assert.equal((await kid.call('GET', '/api/users/1/stats')).status, 403);
  const seen = (await admin.call('GET', `/api/users/${kidId}/stats`)).data;
  assert.equal(seen.top[0].title, 'Up');
  assert.equal(seen.screenTime.dailyMinutes, null);
  assert.equal((await admin.call('GET', `/api/users/${kidId}/history`)).data.length, 1);
  assert.deepEqual((await admin.call('GET', '/api/account/history')).data, [], "the admin's own history is separate");
});
