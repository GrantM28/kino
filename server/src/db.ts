/**
 * SQLite storage through Node's built-in `node:sqlite`.
 *
 * Schema changes are numbered migrations applied in order and recorded in
 * `PRAGMA user_version`, so an existing database upgrades in place when the
 * container is updated. Never edit a migration that has shipped; add a new one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyPendingRestore } from './backup.ts';

/** A migration starting with this runs with foreign keys off (to rebuild a table), then checks them. */
const NO_FOREIGN_KEYS = '-- no foreign keys';

/** The database version this server brings a database up to. */
export const schemaVersion = (): number => MIGRATIONS.length;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE libraries (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('movies', 'shows')),
    path TEXT NOT NULL UNIQUE,
    last_scan_at INTEGER
  );
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('movie', 'show', 'episode')),
    parent_id INTEGER REFERENCES items(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    sort_title TEXT NOT NULL,
    year INTEGER,
    season INTEGER,
    episode INTEGER,
    path TEXT UNIQUE,
    folder TEXT,
    size INTEGER,
    mtime INTEGER,
    duration REAL,
    container TEXT,
    overview TEXT,
    poster TEXT,
    backdrop TEXT,
    tmdb_id INTEGER,
    metadata_checked_at INTEGER,
    added_at INTEGER NOT NULL
  );
  CREATE INDEX items_library ON items(library_id, kind);
  CREATE INDEX items_parent ON items(parent_id);
  CREATE UNIQUE INDEX items_show_folder ON items(library_id, folder) WHERE kind = 'show';
  CREATE TABLE progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    position REAL NOT NULL,
    duration REAL,
    watched INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, item_id)
  );
  `,
  `
  CREATE TABLE subtitles (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    language TEXT,
    label TEXT NOT NULL,
    forced INTEGER NOT NULL DEFAULT 0,
    hearing_impaired INTEGER NOT NULL DEFAULT 0,
    format TEXT NOT NULL
  );
  CREATE INDEX subtitles_item ON subtitles(item_id);
  `,
  `
  ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN ip TEXT;
  ALTER TABLE sessions ADD COLUMN user_agent TEXT;
  CREATE INDEX sessions_user ON sessions(user_id);
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
  ALTER TABLE users ADD COLUMN recovery_codes TEXT;
  ALTER TABLE users ADD COLUMN password_changed_at INTEGER;
  ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    user_id INTEGER,
    username TEXT,
    ip TEXT,
    detail TEXT
  );
  CREATE INDEX events_at ON events(at);
  `,
  `
  ALTER TABLE items ADD COLUMN media_info TEXT;
  `,
  `
  ALTER TABLE items ADD COLUMN genres TEXT;
  ALTER TABLE items ADD COLUMN rating REAL;
  ALTER TABLE items ADD COLUMN content_rating TEXT;
  ALTER TABLE items ADD COLUMN tagline TEXT;
  ALTER TABLE items ADD COLUMN cast_members TEXT;
  ALTER TABLE items ADD COLUMN match_locked INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE my_list (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, item_id)
  );
  `,
  `
  ALTER TABLE users ADD COLUMN max_rating TEXT;
  ALTER TABLE users ADD COLUMN library_access TEXT;
  `,
  `
  ALTER TABLE items ADD COLUMN metadata_source TEXT;
  ALTER TABLE items ADD COLUMN metadata_id TEXT;
  UPDATE items SET metadata_source = 'tmdb', metadata_id = CAST(tmdb_id AS TEXT) WHERE tmdb_id IS NOT NULL;
  -- Titles looked up before the keyless sources existed get another try.
  UPDATE items SET metadata_checked_at = NULL WHERE kind IN ('movie', 'show') AND metadata_id IS NULL;
  `,
  `
  CREATE TABLE people (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    name TEXT NOT NULL,
    photo TEXT,
    photo_url TEXT,
    birth_date TEXT,
    death_date TEXT,
    birthplace TEXT,
    bio TEXT,
    bio_source TEXT,
    known_for TEXT,
    details_checked_at INTEGER,
    UNIQUE (source, source_id)
  );
  CREATE TABLE item_people (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    character TEXT,
    position INTEGER NOT NULL,
    PRIMARY KEY (item_id, person_id)
  );
  CREATE INDEX item_people_person ON item_people(person_id);
  -- Fetch cast again so it links to people with photos.
  UPDATE items SET metadata_checked_at = NULL WHERE kind IN ('movie', 'show') AND metadata_id IS NOT NULL;
  `,
  `
  CREATE TABLE collections (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    name TEXT NOT NULL,
    UNIQUE (source, source_id)
  );
  ALTER TABLE items ADD COLUMN collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL;
  CREATE INDEX items_collection ON items(collection_id);
  -- Look movies up again so they join their collections.
  UPDATE items SET metadata_checked_at = NULL WHERE kind = 'movie' AND metadata_id IS NOT NULL;
  `,
  `
  -- File names now keep dots that belong to a title ("Dr. Caligari"); look up again the titles that failed without them.
  UPDATE items SET metadata_checked_at = NULL
   WHERE kind IN ('movie', 'show') AND metadata_id IS NULL AND (COALESCE(folder, '') LIKE '%.%' OR COALESCE(path, '') LIKE '%.% %');
  `,
  `
  -- When a title's NFO files last changed, so an edited NFO is read again; NULL when it has none.
  ALTER TABLE items ADD COLUMN nfo_mtime INTEGER;
  `,
  `
  -- Profiles: an avatar and an optional PIN per user; a session is locked while its profile waits behind the PIN.
  ALTER TABLE users ADD COLUMN avatar TEXT;
  ALTER TABLE users ADD COLUMN pin_hash TEXT;
  ALTER TABLE sessions ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- Intro and credits detection: cached audio fingerprints per episode file, what was found, and which seasons are done.
  CREATE TABLE fingerprints (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    mtime INTEGER,
    head BLOB NOT NULL,
    tail BLOB NOT NULL,
    tail_start REAL NOT NULL
  );
  CREATE TABLE markers (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('intro', 'credits')),
    start_at REAL NOT NULL,
    end_at REAL NOT NULL,
    PRIMARY KEY (item_id, kind)
  );
  CREATE TABLE marker_seasons (
    show_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    season INTEGER NOT NULL,
    signature TEXT NOT NULL,
    PRIMARY KEY (show_id, season)
  );
  `,
  `
  -- Trailers: files beside the media, and a YouTube video from the metadata sources.
  CREATE TABLE trailers (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    size INTEGER,
    mtime INTEGER
  );
  CREATE INDEX trailers_item ON trailers(item_id);
  ALTER TABLE items ADD COLUMN trailer TEXT;
  -- Look movies and shows up again where the source has trailers (TVmaze has none).
  UPDATE items SET metadata_checked_at = NULL WHERE kind IN ('movie', 'show') AND metadata_source IN ('tmdb', 'wikidata');
  `,
  `
  -- Subtitles added from the player or found online live in the data folder, not beside the video: scans leave them alone.
  ALTER TABLE subtitles ADD COLUMN source TEXT NOT NULL DEFAULT 'sidecar';
  ALTER TABLE subtitles ADD COLUMN added_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
  -- Server-wide settings an admin makes in the app, such as the OpenSubtitles account.
  CREATE TABLE server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  -- Metadata and artwork an admin set by hand, as JSON; written back after every refresh.
  ALTER TABLE items ADD COLUMN edits TEXT;
  -- A title's logo (its name as artwork), shown in place of the title text.
  ALTER TABLE items ADD COLUMN logo TEXT;
  -- Titles someone marked as a favorite; separate from My List, which is for later.
  CREATE TABLE favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, item_id)
  );
  `,
  `${NO_FOREIGN_KEYS}
  -- Music and audiobook libraries. SQLite can't change a CHECK constraint, so
  -- the libraries table is rebuilt (with foreign keys off, so nothing cascades).
  CREATE TABLE libraries_new (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('movies', 'shows', 'music', 'audiobooks')),
    path TEXT NOT NULL UNIQUE,
    last_scan_at INTEGER
  );
  INSERT INTO libraries_new (id, name, kind, path, last_scan_at) SELECT id, name, kind, path, last_scan_at FROM libraries;
  DROP TABLE libraries;
  ALTER TABLE libraries_new RENAME TO libraries;

  CREATE TABLE artists (
    id INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_name TEXT NOT NULL,
    image TEXT,
    added_at INTEGER NOT NULL,
    UNIQUE (library_id, name)
  );
  CREATE TABLE albums (
    id INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    sort_title TEXT NOT NULL,
    year INTEGER,
    genres TEXT,
    cover TEXT,
    -- The folder its tracks are in; an album is one folder, or one album tag within it.
    folder TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    UNIQUE (library_id, artist_id, title)
  );
  CREATE INDEX albums_artist ON albums(artist_id);
  CREATE TABLE tracks (
    id INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    -- The track's own artist, when it differs from the album's (a feature, a compilation).
    artist TEXT,
    disc INTEGER,
    track INTEGER,
    duration REAL,
    codec TEXT,
    path TEXT NOT NULL UNIQUE,
    size INTEGER,
    mtime INTEGER,
    added_at INTEGER NOT NULL
  );
  CREATE INDEX tracks_album ON tracks(album_id);
  CREATE TABLE books (
    id INTEGER PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    sort_title TEXT NOT NULL,
    author TEXT,
    narrator TEXT,
    year INTEGER,
    overview TEXT,
    genres TEXT,
    cover TEXT,
    folder TEXT NOT NULL,
    duration REAL,
    added_at INTEGER NOT NULL,
    UNIQUE (library_id, folder)
  );
  -- A book's audio files in listening order; positions run across them all.
  CREATE TABLE book_files (
    id INTEGER PRIMARY KEY,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    -- Where this file starts in the whole book, in seconds.
    offset REAL NOT NULL,
    duration REAL,
    codec TEXT,
    path TEXT NOT NULL UNIQUE,
    size INTEGER,
    mtime INTEGER
  );
  CREATE INDEX book_files_book ON book_files(book_id, position);
  CREATE TABLE book_chapters (
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    -- Where it starts in the whole book, in seconds.
    start REAL NOT NULL,
    PRIMARY KEY (book_id, position)
  );
  CREATE TABLE book_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position REAL NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id)
  );
  `,
  `
  -- Live TV: tuners (an HDHomeRun or an M3U playlist), their channels, the guide, and recordings.
  CREATE TABLE tuners (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('hdhomerun', 'm3u')),
    name TEXT NOT NULL,
    -- The HDHomeRun's address, or the playlist's URL.
    url TEXT NOT NULL,
    -- An XMLTV guide; for an HDHomeRun without one, SiliconDust's guide is used.
    guide_url TEXT,
    device_id TEXT,
    device_auth TEXT,
    -- How many channels it can stream at once; null for no limit.
    tuner_count INTEGER,
    refreshed_at INTEGER,
    guide_refreshed_at INTEGER,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE channels (
    id INTEGER PRIMARY KEY,
    tuner_id INTEGER NOT NULL REFERENCES tuners(id) ON DELETE CASCADE,
    number TEXT NOT NULL,
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    logo TEXT,
    guide_id TEXT,
    grp TEXT,
    sort_key REAL NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    UNIQUE (tuner_id, number, name)
  );
  CREATE TABLE programs (
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    start INTEGER NOT NULL,
    end INTEGER NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    description TEXT,
    category TEXT,
    season INTEGER,
    episode INTEGER,
    is_new INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (channel_id, start)
  );
  CREATE INDEX programs_time ON programs(start, end);
  CREATE INDEX programs_title ON programs(title);
  -- "Record every showing of this title" (on one channel, or any).
  CREATE TABLE recording_rules (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
    new_only INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE recordings (
    id INTEGER PRIMARY KEY,
    channel_id INTEGER REFERENCES channels(id) ON DELETE SET NULL,
    channel_name TEXT NOT NULL,
    rule_id INTEGER REFERENCES recording_rules(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    description TEXT,
    season INTEGER,
    episode INTEGER,
    start INTEGER NOT NULL,
    end INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('scheduled', 'recording', 'done', 'failed', 'cancelled')),
    path TEXT,
    size INTEGER,
    error TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX recordings_time ON recordings(status, start);
  CREATE UNIQUE INDEX recordings_slot ON recordings(channel_id, start) WHERE status IN ('scheduled', 'recording');
  `,
  // 19: missing covers are looked for again, and music read before featured artists were folded into the main artist, and
  // before tagger placeholders became Singles, is read again on the next scan.
  `
  UPDATE tracks SET mtime = -1 WHERE album_id IN (
    SELECT a.id FROM albums a JOIN artists r ON r.id = a.artist_id
    WHERE r.name LIKE '% feat.%' OR r.name LIKE '% feat %' OR r.name LIKE '% ft.%' OR r.name LIKE '% ft %' OR r.name LIKE '% featuring %'
      OR a.title LIKE '[standalone recording%' OR a.title LIKE '[non-album track%' OR a.title LIKE '[unknown%'
  );
  -- Covers are looked for once; more picture names are recognised now, so look again.
  UPDATE albums SET cover = NULL WHERE cover = '';
  UPDATE books SET cover = NULL WHERE cover = '';
  `,
  // 20: details an admin set on an album or book by hand or by Fix match, written back after every scan.
  `
  ALTER TABLE albums ADD COLUMN edits TEXT;
  ALTER TABLE books ADD COLUMN edits TEXT;
  `,
  // 21: indexes for the questions asked most: is anyone watching (asked by background work every few seconds), and what's new.
  `
  CREATE INDEX progress_updated ON progress(updated_at);
  CREATE INDEX items_added ON items(kind, added_at);
  `,
  // 22: episodes numbered straight through (anime's "145"), placed in a season by the show's season sizes from its source.
  `
  ALTER TABLE items ADD COLUMN absolute_episode INTEGER;
  ALTER TABLE items ADD COLUMN season_sizes TEXT;
  `,
  // 23: the audio and subtitle language each profile chose for a show, for every episode of it. NULL: no choice; '' subtitles: off.
  `
  CREATE TABLE show_tracks (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    show_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    audio_language TEXT,
    subtitle_language TEXT,
    PRIMARY KEY (user_id, show_id)
  );
  `,
  // 24: per-rule padding and clean-up, padding copied to each recording, when a recording was watched, and favorite channels.
  `
  ALTER TABLE recording_rules ADD COLUMN start_early INTEGER;
  ALTER TABLE recording_rules ADD COLUMN end_late INTEGER;
  ALTER TABLE recording_rules ADD COLUMN keep INTEGER;
  ALTER TABLE recording_rules ADD COLUMN delete_watched INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE recordings ADD COLUMN start_early INTEGER;
  ALTER TABLE recordings ADD COLUMN end_late INTEGER;
  ALTER TABLE recordings ADD COLUMN watched_at INTEGER;
  CREATE TABLE channel_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, channel_id)
  );
  `,
  // 25: kids mode, screen-time limits, and the per-day watch log behind them and the stats.
  `
  ALTER TABLE users ADD COLUMN kids INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN daily_minutes INTEGER;
  ALTER TABLE users ADD COLUMN bedtime TEXT;
  CREATE TABLE watch_log (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, item_id, day)
  );
  CREATE INDEX watch_log_day ON watch_log(user_id, day);
  `,
  // 26: devices that get push notifications, and which kinds.
  `
  CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    topics TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
];


export type Db = DatabaseSync;

export function openDatabase(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true });
  applyPendingRestore(dataDir);
  const db = new DatabaseSync(path.join(dataDir, 'kino.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  // With WAL, NORMAL still never corrupts the database and skips a disk flush on every write; a bigger
  // page cache and memory-mapped reads keep a large library's pages in memory.
  db.exec('PRAGMA synchronous = NORMAL; PRAGMA cache_size = -32000; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 268435456;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = row.user_version; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version]!;
    // Foreign keys can only be switched outside a transaction.
    const rebuild = sql.trimStart().startsWith(NO_FOREIGN_KEYS);
    if (rebuild) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      if (rebuild && (db.prepare('PRAGMA foreign_key_check').all() as unknown[]).length) throw new Error(`Migration ${version + 1} left broken references.`);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      if (rebuild) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

/** Runs `fn` inside a transaction, rolling back if it throws. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
