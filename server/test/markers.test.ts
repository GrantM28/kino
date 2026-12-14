/**
 * Intro and credits detection across a season: the choice of markers from
 * fingerprints, and (where ffmpeg is installed) the whole path from episode
 * files on disk to the markers the player is given.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fingerprint } from '../src/fingerprint.ts';
import { audioArgs, detectSeason, tailStart } from '../src/markers.ts';
import { music, reencode, toPcm, wav } from './audio.ts';
import { hasFfmpeg, startServer } from './helpers.ts';

const near = (actual: number | undefined, expected: number, label: string) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1, `${label}: ${actual}, expected about ${expected}`);

test('each episode gets the intro and credits it shares with a neighbour; a pilot without the theme gets none', () => {
  const theme = music(35, 100);
  const credits = music(25, 101);
  const head = (index: number, at: number | null) => fingerprint(toPcm(...(at === null ? [music(120, 200 + index)] : [music(at, 200 + index), reencode(theme, 300 + index), music(60, 400 + index)])));
  const tail = (index: number) => fingerprint(toPcm(music(30, 500 + index), reencode(credits, 600 + index), music(5, 700 + index)));
  const episode = (index: number, introAt: number | null) => ({ head: head(index, introAt), tail: tail(index), tailStart: 1000, duration: 1060 });
  const found = detectSeason([episode(1, null), episode(2, 8), episode(3, 61.5), null]);

  assert.equal(found[0]!.intro, undefined, 'the pilot has no intro');
  near(found[1]!.intro?.start, 8, 'episode 2 intro start');
  near(found[1]!.intro?.end, 43, 'episode 2 intro end');
  near(found[2]!.intro?.start, 61.5, 'episode 3 intro start');
  for (const [index, markers] of found.slice(0, 3).entries()) {
    near(markers.credits?.start, 1030, `episode ${index + 1} credits start`);
    near(markers.credits?.end, 1055, `episode ${index + 1} credits end`);
  }
  assert.deepEqual(found[3], {}, 'an episode that could not be read gets nothing');
});

test('ffmpeg is asked for one audio track as raw samples, reading local files only', () => {
  const args = audioArgs('/tv/Show/S01E01.mkv', 900, 480, 1);
  assert.deepEqual(args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2), ['-protocol_whitelist', 'file']);
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'), 'seeks before opening, which is fast');
  assert.deepEqual(args.slice(args.indexOf('-map'), args.indexOf('-map') + 2), ['-map', '0:a:1']);
  assert.equal(args.at(-1), 'pipe:1');
  assert.equal(audioArgs('/a.mkv', 0, 600, 0).includes('-ss'), false);
  assert.equal(tailStart(3000), 2520);
  assert.equal(tailStart(600), 300, 'never searches the first half for credits');
});

test('episodes on disk get skip markers after a scan', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', TRICKPLAY: 'false', VIDEO_ARTWORK: 'false' });
  try {
    const theme = music(30, 1);
    const credits = music(20, 2);
    const season = path.join(server.root, 'tv', 'Test Show', 'Season 01');
    fs.mkdirSync(season, { recursive: true });
    // Three 100-second episodes: a cold open of different length, the theme, the episode, then the credits at 70 s.
    for (const [index, coldOpen] of [8, 15, 4].entries()) {
      const pcm = toPcm(music(coldOpen, 10 + index), theme, music(70 - coldOpen - 30, 20 + index), credits, music(10, 30 + index));
      const audio = path.join(server.root, `episode${index}.wav`);
      fs.writeFileSync(audio, wav(pcm));
      execFileSync('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=5', '-i', audio,
        '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', '-b:a', '96k', path.join(season, `Test Show - S01E0${index + 1}.mkv`),
      ]);
    }
    const admin = server.client();
    assert.equal((await admin.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode })).status, 201);
    assert.equal((await admin.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: path.join(server.root, 'tv') })).status, 201);
    await server.app.libraries.idle();
    await server.app.context.markers.idle();

    const show = ((await admin.call('GET', `/api/libraries/1/items`)).data as { id: number }[])[0]!;
    const episodes = ((await admin.call('GET', `/api/items/${show.id}`)).data.episodes as { id: number }[]);
    assert.equal(episodes.length, 3);
    for (const [index, coldOpen] of [8, 15, 4].entries()) {
      const { markers } = (await admin.call('GET', `/api/items/${episodes[index]!.id}`)).data as { markers: { intro?: { start: number; end: number }; credits?: { start: number; end: number } } };
      near(markers.intro?.start, coldOpen, `episode ${index + 1} intro start`);
      near(markers.intro?.end, coldOpen + 30, `episode ${index + 1} intro end`);
      near(markers.credits?.start, 70, `episode ${index + 1} credits start`);
    }
    // Nothing changed, so a later scan analyzes nothing again.
    server.app.context.markers.queueChanged();
    await server.app.context.markers.idle();
  } finally {
    await server.close();
  }
});

test('intro detection reads no files while someone is watching, and carries on after', async () => {
  const { openDatabase } = await import('../src/db.ts');
  const { MarkerService } = await import('../src/markers.ts');
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? process.env.TEMP ?? '/tmp', 'kino-markers-busy-'));
  const db = openDatabase(dir);
  try {
    db.prepare("INSERT INTO libraries (id, name, kind, path) VALUES (1, 'TV', 'shows', ?)").run(dir);
    db.prepare("INSERT INTO items (id, library_id, kind, title, sort_title, folder, added_at) VALUES (1, 1, 'show', 'Show', 'show', 'Show', 0)").run();
    const info = JSON.stringify({ duration: 1800, audio: [{ order: 0, isDefault: true }], video: null, subtitles: [] });
    for (const episode of [1, 2]) {
      db.prepare("INSERT INTO items (library_id, kind, parent_id, title, sort_title, season, episode, path, mtime, duration, media_info, added_at) VALUES (1, 'episode', 1, ?, ?, 1, ?, ?, 1, 1800, ?, 0)")
        .run(`Episode ${episode}`, `episode ${episode}`, episode, path.join(dir, `missing-${episode}.mkv`), info);
    }
    // An ffmpeg that can't run: if analysis read anything, it would fail and the season would finish at once.
    const markers = new MarkerService(db, path.join(dir, 'no-ffmpeg'), true);
    let watching = true;
    markers.busy = () => watching;
    markers.queueChanged();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(markers.activity().paused, true);
    assert.equal(markers.activity().current?.season, 1);
    watching = false;
    const done = markers.idle();
    // It checks again within a few seconds; stopping wakes it at once instead of waiting.
    markers.stop();
    await done;
    assert.equal(markers.activity().paused, false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
