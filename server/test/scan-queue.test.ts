/**
 * Scans and lookups: reading a library's folders never waits behind another
 * library's metadata lookups, which can take hours on a large first scan.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../src/db.ts';
import { LibraryManager } from '../src/libraries.ts';
import type { MetadataService } from '../src/metadata.ts';

test('a library queued during slow lookups is scanned at once, then the lookups carry on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-queue-'));
  for (const name of ['Alien (1979)', 'Heat (1995)']) {
    fs.mkdirSync(path.join(root, 'movies', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'movies', name, `${name}.mkv`), 'x');
  }
  fs.mkdirSync(path.join(root, 'tv', 'Lost', 'Season 01'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tv', 'Lost', 'Season 01', 'Lost - S01E01.mkv'), 'x');
  const db = openDatabase(path.join(root, 'data'));

  const events: string[] = [];
  let release!: () => void;
  const released = new Promise<void>(resolve => (release = resolve));
  // Stands in for a slow source: looks up one title, then waits until told to go on or to step aside.
  const metadata = {
    async refreshPending(libraryId: number, stopEarly: () => boolean) {
      events.push(`lookup ${libraryId}`);
      while (!stopEarly()) {
        if (await Promise.race([released.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 5))])) {
          events.push(`lookup ${libraryId} done`);
          return { deferred: 0, stopped: false };
        }
      }
      events.push(`lookup ${libraryId} paused`);
      return { deferred: 0, stopped: true };
    },
  } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, 'kino-no-ffprobe', [root]);
  const insert = db.prepare('INSERT INTO libraries (name, kind, path) VALUES (?, ?, ?) RETURNING id');
  const movies = (insert.get('Movies', 'movies', path.join(root, 'movies')) as { id: number }).id;
  const tv = (insert.get('TV', 'shows', path.join(root, 'tv')) as { id: number }).id;

  libraries.scan(movies);
  while (!events.includes(`lookup ${movies}`)) await new Promise(resolve => setTimeout(resolve, 5));
  const busy = libraries.activity();
  assert.deepEqual([busy.task?.library, busy.task?.phase], ['Movies', 'lookup'], 'the dashboard sees the lookups');
  libraries.scan(tv);
  while (!(db.prepare("SELECT COUNT(*) AS n FROM items WHERE kind = 'episode'").get() as { n: number }).n) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(events.includes(`lookup ${movies} paused`), 'the movie lookups stepped aside for the TV scan');
  assert.ok(libraries.list().every(library => library.scanning), 'both still busy while lookups remain');

  release();
  await libraries.idle();
  assert.deepEqual(events.filter(event => event.endsWith('done')), [`lookup ${movies} done`, `lookup ${tv} done`], 'the paused lookups resumed first');
  assert.ok(libraries.list().every(library => !library.scanning));
  db.close();
});

test('a rescan renames unmatched movies Kino now reads better, and leaves matched ones alone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-rename-'));
  for (const name of ['Dirty Dancing 1987 REMASTERED', 'Moneyball 2011 REMASTERED']) {
    fs.mkdirSync(path.join(root, 'movies', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'movies', name, `${name}.mkv`), 'x');
  }
  const db = openDatabase(path.join(root, 'data'));
  const metadata = { refreshPending: async () => ({ deferred: 0, stopped: false }) } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, 'kino-no-ffprobe', [root]);
  const id = (db.prepare("INSERT INTO libraries (name, kind, path) VALUES ('Movies', 'movies', ?) RETURNING id").get(path.join(root, 'movies')) as { id: number }).id;
  libraries.scan(id);
  await libraries.idle();
  // As an older Kino named them; one has since been matched.
  db.prepare("UPDATE items SET title = 'Dirty Dancing 1987 REMASTERED', year = NULL, metadata_checked_at = 1 WHERE title = 'Dirty Dancing'").run();
  db.prepare("UPDATE items SET title = 'Moneyball 2011 REMASTERED', year = NULL, metadata_source = 'tmdb' WHERE title = 'Moneyball'").run();

  libraries.scan(id);
  await libraries.idle();
  const rows = db.prepare("SELECT title, year, metadata_checked_at FROM items WHERE kind = 'movie' ORDER BY title").all() as { title: string; year: number | null; metadata_checked_at: number | null }[];
  assert.deepEqual(rows.map(row => [row.title, row.year, row.metadata_checked_at]), [['Dirty Dancing', 1987, null], ['Moneyball 2011 REMASTERED', null, null]]);
  db.close();
});

test('a rescan renames unmatched shows from their folder, and leaves matched ones alone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-rename-shows-'));
  for (const name of ['From Scratch 2022 S01 COMPLETE', 'Shogun 2024 S01 1080p']) {
    fs.mkdirSync(path.join(root, 'tv', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'tv', name, 'Show - S01E01.mkv'), 'x');
  }
  const db = openDatabase(path.join(root, 'data'));
  const metadata = { refreshPending: async () => ({ deferred: 0, stopped: false }) } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, 'kino-no-ffprobe', [root]);
  const id = (db.prepare("INSERT INTO libraries (name, kind, path) VALUES ('TV', 'shows', ?) RETURNING id").get(path.join(root, 'tv')) as { id: number }).id;
  libraries.scan(id);
  await libraries.idle();
  // As an older Kino named them, already looked up and not found; one has since been matched by hand.
  db.prepare("UPDATE items SET title = 'From Scratch 2022 S01 COMPLETE', year = NULL, metadata_checked_at = 1 WHERE kind = 'show' AND title = 'From Scratch'").run();
  db.prepare("UPDATE items SET title = 'Shogun 2024 S01', year = NULL, match_locked = 1 WHERE kind = 'show' AND title = 'Shogun'").run();

  libraries.scan(id);
  await libraries.idle();
  const rows = db.prepare("SELECT title, year, metadata_checked_at FROM items WHERE kind = 'show' ORDER BY title").all() as { title: string; year: number | null; metadata_checked_at: number | null }[];
  assert.deepEqual(rows.map(row => [row.title, row.year, row.metadata_checked_at]), [['From Scratch', 2022, null], ['Shogun 2024 S01', null, null]]);
  db.close();
});
