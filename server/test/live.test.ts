/** Live TV: reading tuners, playlists and guides; the guide and recordings; who may use it; and (with ffmpeg) streaming and recording. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Config } from '../src/config.ts';
import { openDatabase } from '../src/db.ts';
import { channelSortKey, liveArgs, LiveTv, recordArgs, recordingPath, segmentCount } from '../src/live.ts';
import { parseHdhrDiscover, parseHdhrGuide, parseHdhrLineup, parseM3u, parseXmltv, parseXmltvTime } from '../src/live-sources.ts';
import type { Transcoder } from '../src/transcode.ts';
import { hasFfmpeg, startServer } from './helpers.ts';

const HOUR = 3600_000;

test('an M3U playlist gives channels with their guide ids, logos and groups, and names its guide', () => {
  const { channels, guideUrl } = parseM3u([
    '#EXTM3U x-tvg-url="https://guide.example/epg.xml.gz"',
    '#EXTINF:-1 tvg-id="news.us" tvg-chno="4.1" tvg-logo="https://logos.example/news.png" group-title="News, Weather",News, Live',
    'https://streams.example/news.m3u8',
    '#EXTINF:-1,Plain Channel',
    '#EXTGRP:Movies',
    'http://streams.example/plain.ts',
    '#EXTINF:-1,Broken entry',
    'not-a-url',
  ].join('\n'));
  assert.equal(guideUrl, 'https://guide.example/epg.xml.gz');
  assert.deepEqual(channels.map(channel => [channel.number, channel.name, channel.guideId, channel.group]), [['4.1', 'News, Live', 'news.us', 'News, Weather'], ['2', 'Plain Channel', null, 'Movies']]);
  assert.equal(channels[0]!.logo, 'https://logos.example/news.png');
});

test('XMLTV times keep their offset, entities are decoded, and episode numbers count from one', () => {
  assert.equal(parseXmltvTime('20261214190000 +0100'), Date.UTC(2026, 11, 14, 18));
  assert.equal(parseXmltvTime('202612141900'), Date.UTC(2026, 11, 14, 19));
  const since = Date.UTC(2026, 11, 14, 0);
  const { channels, programs } = parseXmltv(`<?xml version="1.0"?><tv>
    <channel id="news.us"><display-name>4.1 News</display-name><display-name>News</display-name><icon src="https://logos.example/n.png"/></channel>
    <programme start="20261214190000 +0000" stop="20261214200000 +0000" channel="news.us">
      <title lang="en">Tom &amp; Jerry&#39;s</title><sub-title>Cat &lt;3 Mouse</sub-title><desc><![CDATA[A chase.]]></desc>
      <category>Kids</category><episode-num system="xmltv_ns">2.4.0/1</episode-num><new/>
    </programme>
    <programme start="20261213100000 +0000" stop="20261213110000 +0000" channel="news.us"><title>Yesterday</title></programme>
    <programme start="20261214200000 +0000" stop="20261214210000 +0000" channel="news.us"><title>Rerun</title><episode-num system="onscreen">S05E10</episode-num><previously-shown/></programme>
  </tv>`, since);
  assert.deepEqual(channels, [{ id: 'news.us', names: ['4.1 News', 'News'], icon: 'https://logos.example/n.png' }]);
  assert.equal(programs.length, 2, 'programs that ended before `since` are dropped');
  assert.deepEqual([programs[0]!.title, programs[0]!.subtitle, programs[0]!.description, programs[0]!.season, programs[0]!.episode, programs[0]!.isNew], ["Tom & Jerry's", 'Cat <3 Mouse', 'A chase.', 3, 5, true]);
  assert.deepEqual([programs[1]!.season, programs[1]!.episode, programs[1]!.isNew], [5, 10, false]);
});

test("an HDHomeRun's discover, lineup and guide are read, leaving out encrypted channels", () => {
  const device = parseHdhrDiscover({ FriendlyName: 'HDHomeRun FLEX 4K', ModelNumber: 'HDFX-4K', DeviceID: '1234ABCD', DeviceAuth: 'auth', TunerCount: 4, BaseURL: 'http://10.0.0.5', LineupURL: 'http://10.0.0.5/lineup.json' }, 'http://10.0.0.5');
  assert.deepEqual([device.tunerCount, device.lineupUrl, device.deviceAuth], [4, 'http://10.0.0.5/lineup.json', 'auth']);
  assert.throws(() => parseHdhrDiscover({ hello: 'world' }, 'http://x'), /HDHomeRun/);
  const lineup = parseHdhrLineup([
    { GuideNumber: '2.1', GuideName: 'WCBS', URL: 'http://10.0.0.5:5004/auto/v2.1', HD: 1 },
    { GuideNumber: '9.1', GuideName: 'Paid', URL: 'http://10.0.0.5:5004/auto/v9.1', DRM: 1 },
  ]);
  assert.deepEqual(lineup.map(channel => channel.number), ['2.1']);
  const guide = parseHdhrGuide([{ GuideNumber: '2.1', ImageURL: 'https://img/2.png', Guide: [{ StartTime: 1797000000, EndTime: 1797001800, Title: 'News', EpisodeNumber: 'S02E03', Filter: ['News'] }] }]);
  assert.deepEqual([guide.programs[0]!.start, guide.programs[0]!.season, guide.programs[0]!.category, guide.logos.get('2.1')], [1797000000_000, 2, 'News', 'https://img/2.png']);
});

test('channel numbers sort as numbers, and recordings get tidy file names', () => {
  assert.deepEqual(['10.1', '2.2', '2.1', '5', 'News'].sort((a, b) => channelSortKey(a) - channelSortKey(b)), ['2.1', '2.2', '5', '10.1', 'News']);
  const file = recordingPath('/rec', { title: 'Jeopardy!: Tournament', subtitle: 'Day 1/2', season: 41, episode: 7, start: new Date(2026, 11, 14, 19, 30).getTime() });
  assert.equal(file, path.join('/rec', 'Jeopardy! Tournament', 'Jeopardy! Tournament - S41E07 - Day 1 2 (2026-12-14 1930).ts'));
});

test('live streams are deinterlaced, never upscaled, and recordings copy the stream', () => {
  const args = liveArgs({ encoder: 'libx264', renderDevice: '/dev/dri/renderD128', input: 'http://10.0.0.5:5004/auto/v2.1', dir: '/tmp/x', live: true });
  const filters = args[args.indexOf('-vf') + 1]!;
  assert.match(filters, /^yadif=deint=interlaced,scale=-2:'min\(1080,ih\)',format=yuv420p$/);
  assert.ok(args.includes('-reconnect'), 'network streams reconnect');
  assert.ok(!args[args.indexOf('-protocol_whitelist') + 1]!.includes('file'), "a network stream can't open local files");
  assert.ok(args.includes('delete_segments+independent_segments+temp_file+omit_endlist'));
  assert.equal(args[args.indexOf('-preset') + 1], 'superfast', 'a live channel is converted with a lighter preset, to keep up');
  assert.equal(args[args.indexOf('-hls_time') + 1], '2');
  assert.ok(args.includes('aresample=async=1:first_pts=0'), 'the sound is kept in step with the clock');
  assert.equal(args[args.indexOf('-hls_list_size') + 1], '900', 'the last half hour stays, to pause and rewind');
  const playback = liveArgs({ encoder: 'libx264', renderDevice: '', input: '/rec/a.ts', dir: '/tmp/x', live: false });
  assert.ok(!playback.includes('-reconnect') && playback.includes('event'), 'a recording plays back as a growing VOD playlist');
  assert.equal(playback[playback.indexOf('-preset') + 1], 'veryfast', 'a recording converts faster than real time anyway');
  assert.equal(segmentCount('#EXTM3U\n#EXTINF:2.0,\nseg0.ts\n#EXTINF:2.0,\nseg1.ts\n'), 2);
  const record = recordArgs('http://10.0.0.5:5004/auto/v2.1', '/rec/a.ts', 3720);
  assert.deepEqual(record.slice(record.indexOf('-t'), record.indexOf('-t') + 2), ['-t', '3720']);
  assert.ok(record.includes('copy'));
});

/** A fake HDHomeRun (and XMLTV guide) on a local port. */
async function fakeTuner(streamFile?: string) {
  let lineup: object[] = [
    { GuideNumber: '2.1', GuideName: 'NEWS', URL: '' },
    { GuideNumber: '4.1', GuideName: 'MOVIES', URL: '' },
  ];
  let guide = '';
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (req.url === '/discover.json') return res.end(JSON.stringify({ FriendlyName: 'Fake HDHR', DeviceID: 'FAKE0001', TunerCount: 1, BaseURL: base, LineupURL: `${base}/lineup.json` }));
    if (req.url === '/lineup.json') return res.end(JSON.stringify(lineup.map(entry => ({ ...entry, URL: `${base}/stream` }))));
    if (req.url === '/guide.xml') return res.end(guide);
    if (req.url === '/stream' && streamFile) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      return fs.createReadStream(streamFile).pipe(res);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    setLineup: (next: object[]) => (lineup = next),
    setGuide: (xml: string) => (guide = xml),
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

const stamp = (time: number) => new Date(time).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';

function xmltv(now: number): string {
  const show = (channel: string, start: number, end: number, title: string, extra = '') => `<programme start="${stamp(start)}" stop="${stamp(end)}" channel="${channel}"><title>${title}</title>${extra}</programme>`;
  return `<tv><channel id="news"><display-name>2.1</display-name></channel><channel id="movies"><display-name>MOVIES</display-name></channel>
    ${show('news', now - HOUR / 2, now + HOUR / 2, 'Evening News')}
    ${show('news', now + HOUR / 2, now + HOUR, 'Quiz Night', '<sub-title>Round One</sub-title><new/>')}
    ${show('news', now + 25 * HOUR, now + 26 * HOUR, 'Quiz Night', '<sub-title>Round One</sub-title><previously-shown/>')}
    ${show('movies', now + 2 * HOUR, now + 3 * HOUR, 'Quiz Night', '<sub-title>Round Two</sub-title><new/>')}
    ${show('movies', now - HOUR, now + 2 * HOUR, 'Big Film')}</tv>`;
}

function service(root: string, ffmpeg = 'kino-no-ffmpeg') {
  const db = openDatabase(path.join(root, 'data'));
  db.prepare("INSERT INTO users (id, username, password_hash, is_admin, created_at) VALUES (1, 'admin', 'x', 1, 0)").run();
  const config = { dataDir: path.join(root, 'data'), transcodeDir: path.join(root, 'transcodes'), recordingsDir: path.join(root, 'recordings'), ffmpegPath: ffmpeg, renderDevice: '' } as Config;
  const transcoder = { detect: async () => ({ ffmpeg: ffmpeg !== 'kino-no-ffmpeg', encoder: ffmpeg !== 'kino-no-ffmpeg' ? 'libx264' : null }) } as unknown as Transcoder;
  return { db, live: new LiveTv(db, config, transcoder) };
}

test('an HDHomeRun with an XMLTV guide: channels, what is on now and next, and channel ids that survive a rescan', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const tuner = await fakeTuner();
  const now = Date.now();
  tuner.setGuide(xmltv(now));
  const { db, live } = service(root);
  try {
    const added = await live.addTuner({ kind: 'hdhomerun', url: tuner.base.replace('http://', ''), guideUrl: `${tuner.base}/guide.xml`, name: null });
    assert.deepEqual([added.channelCount, added.tunerCount, added.error], [2, 1, null]);
    const channels = live.channels();
    assert.deepEqual(channels.map(channel => [channel.number, channel.now?.title, channel.next?.title]), [['2.1', 'Evening News', 'Quiz Night'], ['4.1', 'Big Film', 'Quiz Night']], 'guide channels match by number or name');

    live.setHidden(channels[1]!.id, true);
    tuner.setLineup([{ GuideNumber: '2.1', GuideName: 'NEWS', URL: '' }, { GuideNumber: '4.1', GuideName: 'MOVIES', URL: '' }, { GuideNumber: '7.1', GuideName: 'NEW ONE', URL: '' }]);
    await live.refreshTuner(added.id, false);
    assert.deepEqual(live.channels().map(channel => channel.number), ['2.1', '7.1'], 'a hidden channel stays hidden after a rescan');
    assert.equal(live.channels(true).find(channel => channel.number === '2.1')?.id, channels[0]!.id, 'ids are kept');
    assert.equal(live.searchGuide('quiz').length, 3);
  } finally {
    live.stop();
    db.close();
    await tuner.close();
  }
});

test('a series rule records each new episode once, and showings that were missed are marked so', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const tuner = await fakeTuner();
  const now = Date.now();
  tuner.setGuide(xmltv(now));
  const { db, live } = service(root);
  try {
    await live.addTuner({ kind: 'hdhomerun', url: tuner.base, guideUrl: `${tuner.base}/guide.xml`, name: 'Antenna' });
    live.addRule('quiz night', null, false, 1);
    const scheduled = live.recordings().filter(recording => recording.status === 'scheduled');
    assert.deepEqual(scheduled.map(recording => recording.subtitle), ['Round One', 'Round Two'], "the repeat of Round One isn't recorded twice");
    assert.equal(live.rules()[0]!.upcoming, 2);

    const film = live.channels().find(channel => channel.number === '4.1')!;
    const id = live.schedule(film.id, film.now!.start, 1);
    assert.equal(live.schedule(film.id, film.now!.start, 1), id, 'scheduling twice gives the same recording');
    assert.equal(live.programs(now, now + 1, [film.id])[0]!.recordingId, id);
    live.removeRecording(id);
    assert.equal(live.recordings().some(recording => recording.id === id), false, 'a cancelled recording leaves the list');

    // The server was off through a showing.
    db.prepare("INSERT INTO recordings (channel_id, channel_name, title, start, end, status, created_at) VALUES (?, 'x', 'Old', ?, ?, 'scheduled', 0)").run(film.id, now - 3 * HOUR, now - 2 * HOUR);
    await live.runSchedule();
    assert.match(live.recordings().find(recording => recording.title === 'Old')!.error ?? '', /wasn't running/);

    live.removeRule(live.rules()[0]!.id);
    assert.equal(live.recordings().filter(recording => recording.status === 'scheduled').length, 0, "removing a rule cancels the showings it scheduled");
  } finally {
    live.stop();
    db.close();
    await tuner.close();
  }
});

test('series padding moves when recording starts, and clean-up keeps the newest few and deletes what was watched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const tuner = await fakeTuner();
  const now = Date.now();
  tuner.setGuide(xmltv(now));
  const { db, live } = service(root);
  try {
    await live.addTuner({ kind: 'hdhomerun', url: tuner.base, guideUrl: `${tuner.base}/guide.xml`, name: 'Antenna' });
    const ruleId = live.addRule('quiz night', null, false, 1);
    assert.deepEqual(live.rules().map(rule => [rule.startEarly, rule.endLate, rule.keep, rule.deleteWatched]), [[1, 2, null, false]], 'a minute early and two late, keeping everything');

    // Round One starts in half an hour: not due with a minute's padding, due with 45.
    await live.runSchedule();
    const roundOne = () => live.recordings().find(recording => recording.subtitle === 'Round One')!;
    assert.equal(roundOne().status, 'scheduled');
    live.updateRule(ruleId, { startEarly: 45, endLate: 10 });
    assert.deepEqual([roundOne().startEarly, roundOne().endLate], [45, 10], 'scheduled showings follow the rule');
    await live.runSchedule();
    assert.notEqual(roundOne().status, 'scheduled', 'it starts 45 minutes early');
    // There's no ffmpeg here, so it fails at once; let that settle.
    for (let tries = 0; roundOne().status === 'recording' && tries < 50; tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.throws(() => live.updateRule(ruleId, { startEarly: 500 }), /0 to 180/);
    assert.throws(() => live.updateRule(ruleId, { keep: 0 }), /1 to 1000/);

    // Four finished episodes on disk; the rule keeps the newest two.
    const folder = path.join(root, 'recordings', 'Quiz Night');
    fs.mkdirSync(folder, { recursive: true });
    const done = [1, 2, 3, 4].map(day => {
      const file = path.join(folder, `day-${day}.ts`);
      fs.writeFileSync(file, 'x');
      return Number(db.prepare("INSERT INTO recordings (channel_id, channel_name, rule_id, title, start, end, status, path, size, created_at) VALUES (NULL, 'x', ?, 'Quiz Night', ?, ?, 'done', ?, 1, 0)").run(ruleId, now - (10 - day) * 24 * HOUR, now - (10 - day) * 24 * HOUR + HOUR, file).lastInsertRowid);
    });
    live.updateRule(ruleId, { keep: 2 });
    const left = () => live.recordings().filter(recording => recording.status === 'done').map(recording => recording.id).sort();
    assert.deepEqual(left(), [done[2], done[3]]);
    assert.ok(!fs.existsSync(path.join(folder, 'day-1.ts')) && fs.existsSync(path.join(folder, 'day-4.ts')), 'their files go too');

    // Delete once watched: a day after watching, not straight away.
    live.updateRule(ruleId, { keep: null, deleteWatched: true });
    live.markWatched(done[3]!);
    assert.equal(live.recordings().find(recording => recording.id === done[3])!.watched, true);
    live.cleanUp();
    assert.deepEqual(left(), [done[2], done[3]], 'just watched, so kept for now');
    db.prepare('UPDATE recordings SET watched_at = ? WHERE id = ?').run(now - 25 * HOUR, done[3]!);
    live.cleanUp();
    assert.deepEqual(left(), [done[2]]);
    assert.throws(() => live.markWatched(999_999), /not found/);
  } finally {
    live.stop();
    db.close();
    await tuner.close();
  }
});

test('favorite channels are each viewer\'s own', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const tuner = await fakeTuner();
  tuner.setGuide(xmltv(Date.now()));
  const { db, live } = service(root);
  try {
    await live.addTuner({ kind: 'hdhomerun', url: tuner.base, guideUrl: `${tuner.base}/guide.xml`, name: 'Antenna' });
    db.prepare("INSERT INTO users (id, username, password_hash, is_admin, created_at) VALUES (2, 'kid', 'x', 0, 0)").run();
    const [news, movies] = live.channels();
    live.setFavorite(1, movies!.id, true);
    live.setFavorite(1, movies!.id, true);
    assert.deepEqual(live.channels(false, 1).map(channel => channel.favorite), [false, true]);
    assert.deepEqual(live.channels(false, 2).map(channel => channel.favorite), [false, false], "someone else's favorites aren't yours");
    live.setFavorite(1, movies!.id, false);
    assert.deepEqual(live.channels(false, 1).map(channel => channel.favorite), [false, false]);
    assert.ok(news);
    assert.throws(() => live.setFavorite(1, 999_999, true), /not found/);
  } finally {
    live.stop();
    db.close();
    await tuner.close();
  }
});

test('an address that is not a tuner is refused, and nothing is kept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const { db, live } = service(root);
  const other = http.createServer((_req, res) => res.end('{"hello":"world"}'));
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(live.addTuner({ kind: 'hdhomerun', url: `127.0.0.1:${(other.address() as AddressInfo).port}`, guideUrl: null, name: null }), /HDHomeRun/);
    assert.equal(live.listTuners().length, 0);
  } finally {
    live.stop();
    db.close();
    other.close();
  }
});

test('only admins manage tuners, and restricted profiles get no live TV', async () => {
  const server = await startServer();
  try {
    const admin = server.client();
    await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    const memberId = (await admin.call('POST', '/api/users', { username: 'member', password: 'a long viewer passphrase' })).data.id;
    const member = server.client();
    await member.call('POST', '/api/login', { username: 'member', password: 'a long viewer passphrase' });
    assert.equal((await member.call('POST', '/api/live/tuners', { kind: 'm3u', url: 'http://x/y.m3u' })).status, 403);
    assert.equal((await admin.call('POST', '/api/live/tuners', { kind: 'm3u', url: 'file:///etc/passwd' })).status, 400);
    assert.equal((await member.call('GET', '/api/live/channels')).status, 200);
    await admin.call('PATCH', `/api/users/${memberId}`, { maxRating: 'PG' });
    assert.equal((await member.call('GET', '/api/live/channels')).status, 403);
    assert.equal((await member.call('GET', '/api/live')).data.available, false);
  } finally {
    await server.close();
  }
});

test('a channel streams to HLS and a recording is written', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-live-'));
  const source = path.join(root, 'source.ts');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '20', '-c:v', 'mpeg2video', '-c:a', 'mp2', '-f', 'mpegts', '-y', source]);
  const tuner = await fakeTuner(source);
  const now = Date.now();
  tuner.setGuide(xmltv(now));
  const { db, live } = service(root, 'ffmpeg');
  try {
    await live.addTuner({ kind: 'hdhomerun', url: tuner.base, guideUrl: `${tuner.base}/guide.xml`, name: null });
    const news = live.channels()[0]!;
    const watching = await live.watch(news.id);
    assert.ok(live.streamFile(watching.sessionId, 'live.m3u8'), 'the playlist is ready when watch() resolves');
    assert.equal((await live.watch(news.id)).sessionId, watching.sessionId, 'a second viewer shares the stream');
    const other = live.channels()[1]!;
    await assert.rejects(live.watch(other.id), /tuners are in use/, 'the one tuner is taken');

    // A recording needs the tuner: the live stream gives way.
    const id = live.schedule(news.id, news.now!.start, 1);
    await live.runSchedule();
    assert.equal(live.streamFile(watching.sessionId, 'live.m3u8'), null, 'the live stream was stopped for the recording');
    assert.equal(live.recordings().find(recording => recording.id === id)?.status, 'recording');
    // Stopped early, it keeps what it has.
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (live.recordings().find(recording => recording.id === id)?.status === 'recording') live.removeRecording(id);
    for (let tries = 0; tries < 80 && live.recordings().find(recording => recording.id === id)?.status === 'recording'; tries++) await new Promise(resolve => setTimeout(resolve, 250));
    const done = live.recordings().find(recording => recording.id === id)!;
    assert.equal(done.status, 'done', done.error ?? '');
    assert.ok((done.size ?? 0) > 1000);
    const playback = await live.playRecording(id);
    assert.ok(live.streamFile(playback.sessionId, 'live.m3u8'));
  } finally {
    live.stop();
    db.close();
    await tuner.close();
  }
});
