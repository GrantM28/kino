/**
 * Episodes whose names have no S01E01: `S01x01`, anime's plain numbers,
 * `Part 2` and `-1`, specials, and YouTube downloads with no number at all,
 * which are ordered by when they were published.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/db.ts';
import { LibraryManager } from '../src/libraries.ts';
import type { MetadataService } from '../src/metadata.ts';
import { dateInName, isSpecial, parseEpisode, parseLooseEpisode } from '../src/parse.ts';

test('S01x01 is a season and episode', () => {
  assert.deepEqual(parseEpisode('The 100 S01x02 Competenze terrestri - Earth Skills ITA.ENG 1080p H265.mkv'), { season: 1, episode: 2, title: 'Competenze terrestri - Earth Skills ITA ENG' });
});

test('episode numbers without a season are found, and years and checksums are not numbers', () => {
  const episode = (name: string) => parseLooseEpisode(name)?.episode ?? null;
  assert.equal(episode('[Magikarp Shiny] Pocket Monsters 02 [WEB][1080p][EAC3].mkv'), 2);
  assert.equal(episode('[Pokémon Fansub] Pokémon Horizons - 141 (VOSTFR-FR 1920x1080 H264 AAC).mp4'), 141);
  assert.equal(episode('[Some-Stuffs] Pocket Monsters (2023) 150 (1080p HEVC 10-bit) [3D36333B].mkv'), 150);
  assert.equal(episode('Sean Diddy Combs Netflix Documentary The Reckoning-3.mkv'), 3);
  assert.equal(episode('Planet Earth Part 2.mkv'), 2);
  assert.equal(episode('Show Episode 12 - The Big One.mkv'), 12);
  assert.equal(parseLooseEpisode('Show Episode 12 - The Big One.mkv')?.title, 'The Big One');
  assert.equal(episode('Cosmos E04.mkv'), 4);
  assert.equal(episode('Becoming a ROYAL KITTEN!.mp4'), null);
  assert.equal(episode('Blade Runner 2049.mkv'), null, 'a year is never an episode');
  assert.equal(episode('5753b8675e62491098c3352867df7e6d.mkv'), null);
  assert.ok(isSpecial("Jeremy Clarkson's Motorworld - Special United Kingdom.mp4"));
  assert.equal(dateInName('Unboxing 20231005 [abc].mp4'), Date.UTC(2023, 9, 5));
});

function write(file: string, mtime?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  if (mtime) fs.utimesSync(file, new Date(mtime), new Date(mtime));
}

test('a scan numbers anime, parts, specials and YouTube downloads, and skips only what it cannot place', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-loose-'));
  const tv = path.join(root, 'tv');
  write(path.join(tv, 'Pokémon', '[Some-Stuffs] Pocket Monsters (2023) 145 (1080p) [C282D06B].mkv'));
  write(path.join(tv, 'Pokémon', '[Some-Stuffs] Pocket Monsters (2023) 148 (1080p) [61476F0D].mkv'));
  write(path.join(tv, 'The Reckoning', 'The Reckoning', 'The Reckoning-1.mkv'));
  write(path.join(tv, 'The Reckoning', 'The Reckoning', 'The Reckoning-2.mkv'));
  write(path.join(tv, 'Motorworld', 'Motorworld - S01E01 - Detroit.mp4'));
  write(path.join(tv, 'Motorworld', 'Motorworld - Special United Kingdom.mp4'));
  write(path.join(tv, 'Family Guy', 'Family Guy - S01E01.mkv'));
  write(path.join(tv, 'Family Guy', '5753b8675e62491098c3352867df7e6d.mkv'));
  // A channel's downloads: one dated by yt-dlp's info file, one by its name, two by their file dates.
  const channel = path.join(tv, 'Art for Kids Hub');
  write(path.join(channel, 'How To Draw A Snowman [aBc123XyZ_0].webm'), Date.UTC(2026, 0, 1));
  fs.writeFileSync(path.join(channel, 'How To Draw A Snowman [aBc123XyZ_0].info.json'), JSON.stringify({ title: 'How To Draw A Snowman', upload_date: '20241120' }));
  write(path.join(channel, 'How To Draw Crocs 20250105.webm'), Date.UTC(2026, 0, 1));
  write(path.join(channel, 'How To Draw A Cute Snowball.webm'), Date.UTC(2024, 11, 24));
  write(path.join(channel, 'How To Draw A Pirate Crab.webm'), Date.UTC(2024, 2, 3));

  const db = openDatabase(path.join(root, 'data'));
  const metadata = { refreshPending: async () => ({ deferred: 0, stopped: false }) } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, 'kino-no-ffprobe', [root]);
  const id = (db.prepare("INSERT INTO libraries (name, kind, path) VALUES ('TV', 'shows', ?) RETURNING id").get(tv) as { id: number }).id;
  const scan = async () => {
    libraries.scan(id);
    await libraries.idle();
  };
  await scan();
  const episodes = (show: string) => db.prepare(
    "SELECT e.season, e.episode, e.title FROM items e JOIN items s ON s.id = e.parent_id WHERE s.folder = ? ORDER BY e.season, e.episode",
  ).all(path.join(tv, show)) as { season: number; episode: number; title: string }[];
  const numbers = (show: string) => episodes(show).map(row => `${row.season}x${row.episode}`);

  assert.deepEqual(numbers('Pokémon'), ['1x145', '1x148']);
  assert.deepEqual(numbers('The Reckoning'), ['1x1', '1x2']);
  assert.deepEqual(numbers('Motorworld'), ['0x1', '1x1'], 'a special goes to season 0');
  assert.deepEqual(episodes('Art for Kids Hub').map(row => `${row.season}x${row.episode} ${row.title}`), [
    '2024x1 How To Draw A Pirate Crab',
    '2024x2 How To Draw A Snowman',
    '2024x3 How To Draw A Cute Snowball',
    '2025x1 How To Draw Crocs 20250105',
  ], 'the year is the season, and they go in the order they were published');
  const skipped = libraries.list().find(entry => entry.id === id)?.lastResult?.skipped ?? [];
  assert.deepEqual(skipped, ['Family Guy/5753b8675e62491098c3352867df7e6d.mkv (no episode number in the name)']);

  // An older video turns up: the channel's numbers move along, though the other files are unchanged.
  write(path.join(channel, 'How To Draw A Turkey.webm'), Date.UTC(2024, 0, 15));
  await scan();
  assert.deepEqual(numbers('Art for Kids Hub'), ['2024x1', '2024x2', '2024x3', '2024x4', '2025x1']);
  assert.equal(episodes('Art for Kids Hub')[0]!.title, 'How To Draw A Turkey');
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
