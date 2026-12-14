/** "Recently added" follows when files arrived in the library folder, not when Kino first scanned them. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/db.ts';
import { LibraryManager } from '../src/libraries.ts';
import type { MetadataService } from '../src/metadata.ts';
import { fileAddedAt } from '../src/scanner.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13);

test('a file is dated by its creation time where the file system keeps one', () => {
  // Copied in last week, keeping a modification date from 2019.
  assert.equal(fileAddedAt({ birthtimeMs: NOW - 7 * DAY, mtimeMs: Date.UTC(2019, 0, 1) }, NOW), NOW - 7 * DAY);
});

test('without a creation time, the modification time', () => {
  assert.equal(fileAddedAt({ birthtimeMs: 0, mtimeMs: NOW - 3 * DAY }, NOW), NOW - 3 * DAY);
});

test('a broken or future timestamp is not believed', () => {
  assert.equal(fileAddedAt({ birthtimeMs: 0, mtimeMs: 0 }, NOW), NOW);
  assert.equal(fileAddedAt({ birthtimeMs: 0, mtimeMs: NOW + 30 * DAY }, NOW), NOW);
});

test('a scan dates titles by their files, corrects older ones, and dates a show by its newest episode', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-added-'));
  const movie = path.join(root, 'movies', 'Heat (1995)', 'Heat (1995).mkv');
  const first = path.join(root, 'tv', 'Fargo', 'Season 01', 'Fargo - S01E01.mkv');
  const second = path.join(root, 'tv', 'Fargo', 'Season 01', 'Fargo - S01E02.mkv');
  for (const file of [movie, first, second]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
  }
  // Where creation times aren't kept, these are what the scan goes by.
  fs.utimesSync(first, new Date(NOW - 20 * DAY), new Date(NOW - 20 * DAY));
  fs.utimesSync(second, new Date(NOW - 2 * DAY), new Date(NOW - 2 * DAY));
  const db = openDatabase(path.join(root, 'data'));
  const metadata = { refreshPending: async () => ({ deferred: 0, stopped: false }) } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, 'kino-no-ffprobe', [root]);
  const add = (name: string, kind: string) => (db.prepare('INSERT INTO libraries (name, kind, path) VALUES (?, ?, ?) RETURNING id').get(name, kind, path.join(root, name.toLowerCase())) as { id: number }).id;
  const movies = add('Movies', 'movies');
  const tv = add('TV', 'shows');
  libraries.scan(movies);
  libraries.scan(tv);
  await libraries.idle();
  const addedAt = (where: string) => (db.prepare(`SELECT added_at FROM items WHERE ${where}`).get() as { added_at: number }).added_at;
  const dated = (file: string) => fileAddedAt(fs.statSync(file));

  assert.equal(addedAt("kind = 'movie'"), dated(movie));
  assert.equal(addedAt('episode = 1'), dated(first));
  assert.equal(addedAt("kind = 'show'"), Math.max(dated(first), dated(second)), 'a show is as new as its newest episode');

  // As an older Kino stored it: the day of the first scan.
  db.prepare("UPDATE items SET added_at = 1 WHERE kind = 'movie'").run();
  libraries.scan(movies);
  await libraries.idle();
  assert.equal(addedAt("kind = 'movie'"), dated(movie), 'an unchanged file gets its date on the next scan');
  db.close();
});
