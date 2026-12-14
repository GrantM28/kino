/** Music and audiobook libraries: reading names and tags, grouping, progress and access. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { albumTitle, folderCover, groupBooks, mainArtist, parseAlbumFolder, parseAudioProbe, parseTrackName, playsNatively } from '../src/audio.ts';
import type { User } from '../src/auth.ts';
import { openDatabase } from '../src/db.ts';
import { LibraryManager } from '../src/libraries.ts';
import { bookLibrary, continueListening, getAlbum, getArtist, getBook, musicLibrary, saveBookProgress, searchAudio } from '../src/listening.ts';
import type { MetadataService } from '../src/metadata.ts';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** A second of silence as a WAV file, which every browser plays and needs no ffmpeg to make. */
function wav(file: string): void {
  const rate = 8000;
  const data = Buffer.alloc(rate * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

const admin = { id: 1, isAdmin: true, libraries: null, maxRating: null } as unknown as User;

function setup(probe = 'kino-no-ffprobe') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-audio-'));
  const db = openDatabase(path.join(root, 'data'));
  db.prepare("INSERT INTO users (id, username, password_hash, is_admin, created_at) VALUES (1, 'admin', 'x', 1, 0)").run();
  const metadata = { refreshPending: async () => ({ deferred: 0, stopped: false }) } as unknown as MetadataService;
  const libraries = new LibraryManager(db, metadata, probe, [root]);
  libraries.audio = { ffmpegPath: hasFfmpeg ? 'ffmpeg' : null, artDir: path.join(root, 'data', 'audio-art') };
  const add = (name: string, kind: string) => (db.prepare('INSERT INTO libraries (name, kind, path) VALUES (?, ?, ?) RETURNING id').get(name, kind, path.join(root, name.toLowerCase())) as { id: number }).id;
  const scan = async (id: number) => {
    libraries.scan(id);
    await libraries.idle();
  };
  return { root, db, libraries, add, scan };
}

test('track and album names come from the usual file and folder names', () => {
  assert.deepEqual(parseTrackName('03 - Karma Police.flac'), { disc: null, track: 3, title: 'Karma Police' });
  assert.deepEqual(parseTrackName('1-07 Lucky.mp3'), { disc: 1, track: 7, title: 'Lucky' });
  assert.deepEqual(parseTrackName('05. Exit Music.m4a'), { disc: null, track: 5, title: 'Exit Music' });
  assert.deepEqual(parseTrackName('Airbag.mp3'), { disc: null, track: null, title: 'Airbag' });
  assert.deepEqual(parseAlbumFolder('Radiohead - OK Computer (1997) [FLAC]'), { artist: 'Radiohead', title: 'OK Computer', year: 1997 });
  assert.deepEqual(parseAlbumFolder('[1997] OK Computer'), { artist: null, title: 'OK Computer', year: 1997 });
});

test("ffprobe's tags are read whatever their case, from the file or its Ogg stream", () => {
  const probe = parseAudioProbe(JSON.stringify({
    format: { duration: '245.5', tags: { TITLE: 'Lucky', ARTIST: 'Radiohead', ALBUM_ARTIST: 'Radiohead', ALBUM: 'OK Computer', track: '11/12', DISC: '1/1', DATE: '1997-05-21', GENRE: 'Alternative; Rock' } },
    streams: [{ codec_type: 'audio', codec_name: 'flac' }, { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }],
  }));
  assert.equal(probe.duration, 245.5);
  assert.equal(probe.codec, 'flac');
  assert.deepEqual([probe.tags.title, probe.tags.albumArtist, probe.tags.album, probe.tags.track, probe.tags.disc, probe.tags.year], ['Lucky', 'Radiohead', 'OK Computer', 11, 1, 1997]);
  assert.equal(probe.hasCover, true);
  const ogg = parseAudioProbe(JSON.stringify({ format: { duration: '10' }, streams: [{ codec_type: 'audio', codec_name: 'vorbis', tags: { title: 'Song' } }] }));
  assert.equal(ogg.tags.title, 'Song');
});

test("a book's chapter marks are read, and a single mark is not a chapter list", () => {
  const probe = parseAudioProbe(JSON.stringify({
    format: { duration: '7200', tags: { album: 'Dune', artist: 'Frank Herbert', composer: 'Scott Brick' } },
    streams: [{ codec_type: 'audio', codec_name: 'aac' }],
    chapters: [{ start_time: '0', tags: { title: 'Opening' } }, { start_time: '1800.5', tags: {} }],
  }));
  assert.deepEqual(probe.chapters, [{ title: 'Opening', start: 0 }, { title: 'Chapter 2', start: 1800.5 }]);
  assert.equal(probe.tags.narrator, 'Scott Brick');
  const one = parseAudioProbe(JSON.stringify({ format: {}, streams: [], chapters: [{ start_time: '0', tags: { title: 'All' } }] }));
  assert.deepEqual(one.chapters, []);
});

test('books are folders, with part folders folded in, or single files side by side', () => {
  const root = path.join(path.sep, 'books');
  const file = (...parts: string[]) => ({ file: path.join(root, ...parts), relative: parts });
  const books = groupBooks([
    file('Herbert', 'Dune', 'CD 1', '01.mp3'),
    file('Herbert', 'Dune', 'CD 2', '01.mp3'),
    file('Tolkien', 'The Hobbit.m4b'),
    file('Tolkien', 'The Two Towers.m4b'),
    file('Loose Book.m4b'),
  ]);
  assert.deepEqual(books.get(path.join(root, 'Herbert', 'Dune')), [path.join(root, 'Herbert', 'Dune', 'CD 1', '01.mp3'), path.join(root, 'Herbert', 'Dune', 'CD 2', '01.mp3')]);
  assert.ok(books.has(path.join(root, 'Tolkien', 'The Hobbit.m4b')));
  assert.ok(books.has(path.join(root, 'Tolkien', 'The Two Towers.m4b')));
  assert.ok(books.has(path.join(root, 'Loose Book.m4b')));
  assert.equal(books.size, 4);
});

test('browsers get files they can play as they are; the rest are converted', () => {
  assert.equal(playsNatively('/m/a.flac', 'flac'), true);
  assert.equal(playsNatively('/m/a.m4a', 'alac'), false);
  assert.equal(playsNatively('/m/a.wma', 'wmav2'), false);
  assert.equal(playsNatively('/m/a.mp3', null), true);
});

test('a music scan builds artists, albums and tracks from the folders, and a rescan removes what left', async () => {
  const { root, db, add, scan } = setup();
  const music = path.join(root, 'music');
  wav(path.join(music, 'Radiohead', 'OK Computer (1997)', '01 - Airbag.wav'));
  wav(path.join(music, 'Radiohead', 'OK Computer (1997)', '02 - Paranoid Android.wav'));
  wav(path.join(music, 'Radiohead', 'Kid A (2000)', 'CD 1', '01 - Everything In Its Right Place.wav'));
  wav(path.join(music, 'Portishead - Dummy', '01 Mysterons.wav'));
  const id = add('Music', 'music');
  await scan(id);

  const library = musicLibrary(db, id);
  assert.deepEqual(library.artists.map(artist => [artist.name, artist.albumCount]), [['Portishead', 1], ['Radiohead', 2]]);
  const ok = library.albums.find(album => album.title === 'OK Computer')!;
  assert.equal(ok.year, 1997);
  assert.equal(ok.trackCount, 2);
  const album = getAlbum(db, admin, ok.id)!;
  assert.deepEqual(album.tracks.map(track => [track.track, track.title, track.artist]), [[1, 'Airbag', 'Radiohead'], [2, 'Paranoid Android', 'Radiohead']]);
  assert.deepEqual(album.more.map(other => other.title), ['Kid A'], 'other albums by the artist');
  const kidA = getAlbum(db, admin, library.albums.find(other => other.title === 'Kid A')!.id)!;
  assert.deepEqual(kidA.tracks.map(track => [track.disc, track.track]), [[1, 1]], 'a CD folder is a disc of its album');
  assert.equal(getArtist(db, admin, ok.artist.id)!.albums.length, 2);
  assert.equal(searchAudio(db, admin, 'paranoid').albums.length, 0, 'search is by album and artist');
  assert.equal(searchAudio(db, admin, 'radio').artists.length, 1);

  fs.rmSync(path.join(music, 'Portishead - Dummy'), { recursive: true });
  await scan(id);
  assert.deepEqual(musicLibrary(db, id).artists.map(artist => artist.name), ['Radiohead'], 'an artist with no albums left is removed');
  db.close();
});

test('an audiobook plays its files as one recording, with a chapter per file, and remembers where you were', async () => {
  const { root, db, add, scan } = setup();
  const books = path.join(root, 'audiobooks');
  wav(path.join(books, 'Frank Herbert', 'Dune (1965)', '01 - Prologue.wav'));
  wav(path.join(books, 'Frank Herbert', 'Dune (1965)', '02 - Arrakis.wav'));
  wav(path.join(books, 'Frank Herbert', 'Dune (1965)', '10 - Epilogue.wav'));
  const id = add('Audiobooks', 'audiobooks');
  await scan(id);

  const [listed] = bookLibrary(db, admin, id).books;
  assert.equal(listed!.title, 'Dune');
  assert.equal(listed!.author, 'Frank Herbert');
  assert.equal(listed!.year, 1965);
  const book = getBook(db, admin, listed!.id)!;
  assert.deepEqual(book.chapters.map(chapter => chapter.title), ['Prologue', 'Arrakis', 'Epilogue'], 'files in natural order, 10 after 2');
  assert.equal(book.files.length, 3);

  saveBookProgress(db, admin.id, book.id, 0.5);
  assert.equal(continueListening(db, admin)[0]?.id, book.id);
  assert.equal(bookLibrary(db, admin, id).listening.length, 1);
  saveBookProgress(db, admin.id, book.id, 0, true);
  assert.equal(continueListening(db, admin).length, 0, 'a finished book leaves Continue listening');

  // Rescanning an unchanged book keeps it, and with it everyone's place.
  saveBookProgress(db, admin.id, book.id, 0.7);
  await scan(id);
  assert.equal(getBook(db, admin, book.id)?.progress?.position, 0.7);
  db.close();
});

test('a profile only sees the audio libraries it is given', async () => {
  const { root, db, add, scan } = setup();
  wav(path.join(root, 'music', 'Artist', 'Album', '01 - Song.wav'));
  const id = add('Music', 'music');
  await scan(id);
  const albumId = musicLibrary(db, id).albums[0]!.id;
  const kid = { id: 2, isAdmin: false, libraries: [], maxRating: null } as unknown as User;
  assert.equal(getAlbum(db, kid, albumId), null);
  assert.equal(searchAudio(db, kid, 'artist').artists.length, 0);
  assert.ok(getAlbum(db, { ...kid, libraries: [id] } as User, albumId));
  db.close();
});

test('tags win over folder names, and covers are taken from the folder', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const { root, db, add, scan } = setup('ffprobe');
  const folder = path.join(root, 'music', 'misc');
  fs.mkdirSync(folder, { recursive: true });
  const song = path.join(folder, 'track.mp3');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '1', '-metadata', 'title=Real Title', '-metadata', 'artist=Real Artist', '-metadata', 'album=Real Album', '-metadata', 'track=4', '-metadata', 'date=2004', '-y', song]);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', '-y', path.join(folder, 'cover.jpg')]);
  const id = add('Music', 'music');
  await scan(id);
  const [album] = musicLibrary(db, id).albums;
  assert.equal(album?.title, 'Real Album');
  assert.equal(album?.artist.name, 'Real Artist');
  assert.equal(album?.year, 2004);
  assert.match(album?.cover ?? '', /^\/api\/audio-art\/album-\d+\.[0-9a-f]{12}\.jpg$/);
  const [track] = getAlbum(db, admin, album!.id)!.tracks;
  assert.deepEqual([track?.track, track?.title], [4, 'Real Title']);
  assert.ok((track?.duration ?? 0) > 0.9);
  db.close();
});

test("a book's files are laid end to end, with chapters at each file's start", { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
  const { root, db, add, scan } = setup('ffprobe');
  const folder = path.join(root, 'audiobooks', 'Author', 'Book');
  fs.mkdirSync(folder, { recursive: true });
  for (const [index, seconds] of [[1, 2], [2, 3]] as const) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(seconds), '-metadata', `title=Part ${index}`, '-metadata', 'album=The Book', '-metadata', 'artist=The Author', '-y', path.join(folder, `0${index}.mp3`)]);
  }
  const id = add('Audiobooks', 'audiobooks');
  await scan(id);
  const [listed] = bookLibrary(db, admin, id).books;
  assert.equal(listed?.title, 'The Book');
  assert.equal(listed?.author, 'The Author');
  const book = getBook(db, admin, listed!.id)!;
  assert.ok(Math.abs((book.duration ?? 0) - 5) < 0.3, `about five seconds long, not ${book.duration}`);
  assert.equal(book.files[0]!.offset, 0);
  assert.ok(Math.abs(book.files[1]!.offset - 2) < 0.2, 'the second file starts where the first ends');
  assert.deepEqual(book.chapters.map(chapter => chapter.title), ['Part 1', 'Part 2']);
  assert.equal(book.chapters[1]!.start, book.files[1]!.offset);
  db.close();
});

test('guests are folded into the album artist, and tagger placeholders become Singles', () => {
  assert.equal(mainArtist('Adventure Club feat. Krewella'), 'Adventure Club');
  assert.equal(mainArtist('Flight Facilities ft Giselle'), 'Flight Facilities');
  assert.equal(mainArtist('Calvin Harris (featuring Rihanna)'), 'Calvin Harris');
  assert.equal(mainArtist('21 Savage & Metro Boomin'), '21 Savage & Metro Boomin', 'a duo stays a duo');
  assert.equal(mainArtist('Featurette'), 'Featurette');
  assert.equal(albumTitle('[standalone recordings]'), 'Singles');
  assert.equal(albumTitle('[non-album tracks]'), 'Singles');
  assert.equal(albumTitle('Graduation'), 'Graduation');
});

test('a cover is found by its usual name, by the book or album name, or as the only picture', () => {
  const dir = path.join('/books', 'Lightlark');
  const images = new Map([[dir, ['back.jpg', 'Lightlark.jpg']], ['/one', ['scan.png']], ['/many', ['a.jpg', 'Front Cover.jpg']], ['/shared', ['Lightlark.jpg', 'Nightbane.jpg', 'cover.jpg']]]);
  assert.equal(folderCover(images, dir, ['Lightlark']), path.join(dir, 'Lightlark.jpg'));
  assert.equal(folderCover(images, dir, []), null, 'two unnamed pictures: no guess');
  assert.equal(folderCover(images, '/one'), path.join('/one', 'scan.png'));
  assert.equal(folderCover(images, '/many'), path.join('/many', 'Front Cover.jpg'));
  assert.equal(folderCover(images, '/shared', ['Nightbane'], true), path.join('/shared', 'Nightbane.jpg'), 'a single-file book takes the picture named like it');
  assert.equal(folderCover(images, '/shared', ['Crowntide'], true), null, "and not another book's cover.jpg");
});

test('music and audiobook scans record when they ran, for the dashboard', async () => {
  const { root, db, add, scan } = setup();
  for (const [name, kind] of [['Music', 'music'], ['Books', 'audiobooks']] as const) {
    fs.mkdirSync(path.join(root, name.toLowerCase()), { recursive: true });
    const id = add(name, kind);
    const before = Date.now();
    await scan(id);
    const row = db.prepare('SELECT last_scan_at FROM libraries WHERE id = ?').get(id) as { last_scan_at: number | null };
    assert.ok(row.last_scan_at !== null && row.last_scan_at >= before, name);
  }
});
