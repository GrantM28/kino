/**
 * Fix match and hand edits for albums and audiobooks.
 *
 * Music and books are read from their tags and folders; this lets an admin
 * correct them. Albums are looked up on MusicBrainz (with covers from the Cover
 * Art Archive), books on Audible's catalog (narrators and square covers) and
 * Open Library. None of them needs a key. What an admin picks or types is kept in the row's `edits` column and
 * written back after every scan, so re-reading the files never undoes it.
 *
 * An album's title and artist come from its tags and are how a scan finds it
 * again, so only its year, genres and cover can be changed here; a book is
 * found by its folder, so all of its details can.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import { reencodeImage } from './images.ts';
import { IMAGE_HOSTS, imageExtension } from './metadata.ts';
import { sortTitle } from './parse.ts';
import { getJson, NetworkError, politeFetch, str, stripHtml, yearOf } from './providers/types.ts';

export type AudioKind = 'album' | 'book';
export type AudioSource = 'musicbrainz' | 'audible' | 'openlibrary';

export interface AudioCandidate {
  source: AudioSource;
  sourceLabel: string;
  id: string;
  title: string;
  /** The artist or author. */
  byline: string | null;
  year: number | null;
  overview: string | null;
  /** A small cover to show in the list, through {@link previewUrl}. */
  cover: string | null;
}

export interface AudioDetails {
  title: string;
  byline: string | null;
  /** For books, when the source knows who reads it. */
  narrator?: string | null;
  year: number | null;
  overview: string | null;
  genres: string[];
  /** The full-size cover, downloaded when the match is chosen. */
  cover: string | null;
}

/** What can be set on each kind; `cover` is a stored file name, or '' for none. */
export interface AudioEdits {
  title?: string;
  author?: string | null;
  narrator?: string | null;
  year?: number | null;
  overview?: string | null;
  genres?: string[];
  cover?: string;
  match?: { source: AudioSource; id: string };
}

export const EDITABLE: Record<AudioKind, (keyof AudioEdits)[]> = {
  album: ['year', 'genres'],
  book: ['title', 'author', 'narrator', 'year', 'overview', 'genres'],
};

export class AudioEditError extends Error {}

const LABELS: Record<AudioSource, string> = { musicbrainz: 'MusicBrainz', audible: 'Audible', openlibrary: 'Open Library' };

/** Hosts covers may come from, including where the Cover Art Archive and Open Library redirect to. */
const COVER_HOST = /^(coverartarchive\.org|([\w-]+\.)*archive\.org|covers\.openlibrary\.org|m\.media-amazon\.com)$/;
const MAX_COVER_BYTES = 15 * 1024 * 1024;

const SOURCES: Record<AudioKind, AudioSource[]> = { album: ['musicbrainz'], book: ['audible', 'openlibrary'] };

const AUDIBLE = 'https://api.audible.com/1.0/catalog/products';
const AUDIBLE_GROUPS = 'contributors,product_desc,product_extended_attrs,media,series,category_ladders';

// ---- Searching --------------------------------------------------------------

/** Lucene's special characters, escaped for a MusicBrainz query. */
const lucene = (text: string) => text.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');

const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** "A, B" from a list of names, or of Audible's `{ name }` entries. */
function joinNames(value: unknown): string | null {
  const names = array(value).map(name => str(typeof name === 'string' ? name : record(name).name, 200)).filter((name): name is string => !!name);
  return names.length ? names.slice(0, 4).join(', ') : null;
}

function audibleCandidate(product: Record<string, unknown>): AudioCandidate {
  const series = record(array(product.series)[0]);
  const seriesName = str(series.title, 200);
  return {
    source: 'audible', sourceLabel: LABELS.audible, id: str(product.asin, 20) ?? '',
    title: [str(product.title, 300), str(product.subtitle, 200)].filter(Boolean).join(': '),
    byline: joinNames(product.authors),
    year: yearOf(product.release_date ?? product.issue_date),
    overview: [
      joinNames(product.narrators) && `Read by ${joinNames(product.narrators)}`,
      seriesName && `${seriesName}${str(series.sequence, 10) ? ` #${str(series.sequence, 10)}` : ''}`,
      typeof product.runtime_length_min === 'number' && `${Math.floor(product.runtime_length_min / 60)} h ${product.runtime_length_min % 60} min`,
    ].filter(Boolean).join(' · ') || null,
    cover: str(record(product.product_images)['500'], 500),
  };
}

/** Audible's genre ladders ("Science Fiction & Fantasy › Fantasy › Epic"), each name once. */
function audibleGenres(ladders: unknown): string[] {
  const names = array(ladders).flatMap(ladder => array(record(ladder).ladder).map(step => str(record(step).name, 40)));
  return [...new Set(names.filter((name): name is string => !!name))].slice(0, 6);
}

async function searchSource(source: AudioSource, title: string, byline: string): Promise<AudioCandidate[]> {
  if (source === 'musicbrainz') {
    const query = [`releasegroup:"${lucene(title)}"`, byline ? `artist:"${lucene(byline)}"` : ''].filter(Boolean).join(' AND ');
    const data = record(await getJson(`https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=12&query=${encodeURIComponent(query)}`));
    return array(data['release-groups']).map(entry => {
      const group = record(entry);
      const id = str(group.id, 64)!;
      const kind = [str(group['primary-type'], 40), ...array(group['secondary-types']).map(type => str(type, 40))].filter(Boolean).join(' · ');
      return {
        source, sourceLabel: LABELS[source], id,
        title: str(group.title, 300) ?? '',
        byline: array(group['artist-credit']).map(credit => `${str(record(credit).name, 200) ?? ''}${str(record(credit).joinphrase, 20) ?? ''}`).join('').trim() || null,
        year: yearOf(group['first-release-date']),
        overview: kind || null,
        cover: `https://coverartarchive.org/release-group/${id}/front-250`,
      };
    }).filter(candidate => candidate.id && candidate.title);
  }
  if (source === 'audible') {
    const params = new URLSearchParams({ title, num_results: '12', products_sort_by: 'Relevance', response_groups: AUDIBLE_GROUPS, image_sizes: '500' });
    if (byline) params.set('author', byline);
    const data = record(await getJson(`${AUDIBLE}?${params}`));
    return array(data.products).map(entry => audibleCandidate(record(entry))).filter(candidate => candidate.id && candidate.title);
  }
  const params = new URLSearchParams({ title, limit: '12', fields: 'key,title,subtitle,author_name,first_publish_year,cover_i' });
  if (byline) params.set('author', byline);
  const data = record(await getJson(`https://openlibrary.org/search.json?${params}`));
  return array(data.docs).map(entry => {
    const doc = record(entry);
    const cover = typeof doc.cover_i === 'number' ? doc.cover_i : null;
    return {
      source, sourceLabel: LABELS[source], id: (str(doc.key, 64) ?? '').replace(/^\/works\//, ''),
      title: [str(doc.title, 300), str(doc.subtitle, 200)].filter(Boolean).join(': '),
      byline: joinNames(doc.author_name),
      year: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : null,
      overview: null,
      cover: cover ? `https://covers.openlibrary.org/b/id/${cover}-M.jpg` : null,
    };
  }).filter(candidate => /^OL\d+W$/.test(candidate.id) && candidate.title);
}

/** Edition labels taggers add to titles, which no catalog has in its title: "(Unabridged)", "[Dramatized Adaptation]". */
const EDITION = /\s*[([](?:(?:un)?abridged(?: edition)?|dramati[sz]ed(?: adaptation)?|retail|audio ?book|audible (?:original|edition)|digital audio)[)\]]/gi;

/** A book's place in its series, as file names put it: "Book 1", "bk 1", "#6", "Vol. 2", "06". */
const NUMBERING = /^(?:(?:book|bk|vol(?:ume)?|no)\.?\s*|#)?\d{1,3}(?:\.\d)?$/i;
/** The same, after a series name: "Throne of Glass 06", "Empyrean, Book 1", "Lightlark Saga #1". */
const SERIES_NUMBER = /^[^\d]+?[\s,]+(?:(?:book|bk|vol(?:ume)?|no)\.?\s*|#)?\d{1,3}(?:\.\d)?$/i;
const TRAILING_NUMBER = /[\s,]+(?:(?:book|bk|vol(?:ume)?|no)\.?\s*|#)\d{1,3}(?:\.\d)?$/i;
/** Series tags in brackets, "[Throne of Glass 06]", or parentheses with a number, "(Empyrean, #1)". */
const SERIES_TAG = /\s*(?:\[[^\]]*\]|\([^)]*(?:#|\d)[^)]*\))\s*/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The title to search for. File names often carry more than the title, which
 * no catalog would match: edition labels, series tags, the book's number and
 * the author's name. "Sarah J. Maas [Throne of Glass 06] Tower of Dawn" searches
 * for "Tower of Dawn", and "Fourth Wing - Empyrean - Book 1" for "Fourth Wing".
 */
export function searchTitle(title: string, author: string | null = null): string {
  let text = title.replace(EDITION, ' ').replace(SERIES_TAG, ' ').replace(/[_]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const name = author?.trim();
  if (name && name.length > 2) {
    const pattern = escapeRegExp(name).replace(/\\\.\s*/g, '\\.?\\s*').replace(/\s+/g, '\\s+');
    text = text.replace(new RegExp(`^${pattern}\\s*[-–:,.]?\\s*`, 'i'), '').replace(new RegExp(`\\s*[-–:,]?\\s*(?:by\\s+)?${pattern}$`, 'i'), '').trim();
  }
  // "Fourth Wing - Empyrean - Book 1": keep the parts that aren't a number or a series and its number.
  const parts = text.split(/\s+[-–]\s+/).map(part => part.trim()).filter(Boolean);
  const kept = parts.filter(part => !NUMBERING.test(part) && !SERIES_NUMBER.test(part));
  const numbered = kept.length < parts.length;
  text = (numbered ? kept[0] ?? parts[0] : parts.join(' - ')) ?? '';
  text = text.replace(TRAILING_NUMBER, '').replace(/^\d{1,3}\s*[-.]\s+/, '').replace(/\s{2,}/g, ' ').trim();
  return text || title.replace(EDITION, '').trim() || title.trim();
}

function plain(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * A source's results with those named what was searched for first, keeping the
 * source's order otherwise: Audible ranks a whole series for "Throne of Glass",
 * and the book of that name should lead.
 */
export function byTitle<T extends { title: string }>(results: T[], title: string): T[] {
  const wanted = plain(title);
  const rank = (result: T) => {
    const name = plain(result.title);
    return name === wanted ? 0 : name.startsWith(`${wanted} `) ? 1 : 2;
  };
  return results.map((result, index) => ({ result, index, rank: rank(result) })).sort((a, b) => a.rank - b.rank || a.index - b.index).map(entry => entry.result);
}

/** Every source's results, interleaved so the best of each come first. */
export async function searchAudio(kind: AudioKind, rawTitle: string, byline: string): Promise<AudioCandidate[]> {
  const title = kind === 'book' ? searchTitle(rawTitle, byline) : rawTitle.replace(EDITION, ' ').replace(/\s{2,}/g, ' ').trim() || rawTitle.trim();
  const lists: AudioCandidate[][] = [];
  const failures: string[] = [];
  for (const source of SOURCES[kind]) {
    try {
      lists.push(byTitle(await searchSource(source, title, byline), title));
    } catch (error) {
      failures.push(`${LABELS[source]}: ${(error as Error).message}`);
    }
  }
  if (failures.length === SOURCES[kind].length) throw new NetworkError(failures.join('; '));
  const merged: AudioCandidate[] = [];
  for (let index = 0; lists.some(list => index < list.length); index++) for (const list of lists) if (list[index]) merged.push(list[index]!);
  return merged;
}

// ---- Details ----------------------------------------------------------------

export async function audioDetails(source: AudioSource, id: string): Promise<AudioDetails> {
  if (source === 'musicbrainz') {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new AudioEditError('Unknown MusicBrainz id.');
    const group = record(await getJson(`https://musicbrainz.org/ws/2/release-group/${id}?fmt=json&inc=artist-credits+genres`));
    if (!group.id) throw new AudioEditError('MusicBrainz no longer has that album.');
    const genres = array(group.genres).map(genre => record(genre)).sort((a, b) => Number(b.count ?? 0) - Number(a.count ?? 0)).map(genre => str(genre.name, 40)).filter((name): name is string => !!name);
    return {
      title: str(group.title, 300) ?? '',
      byline: array(group['artist-credit']).map(credit => `${str(record(credit).name, 200) ?? ''}${str(record(credit).joinphrase, 20) ?? ''}`).join('').trim() || null,
      year: yearOf(group['first-release-date']),
      overview: null,
      genres: genres.slice(0, 6).map(name => name.replace(/\b\w/g, letter => letter.toUpperCase())),
      cover: `https://coverartarchive.org/release-group/${id}/front-1200`,
    };
  }
  if (source === 'audible') {
    if (!/^[A-Z0-9]{10}$/.test(id)) throw new AudioEditError('Unknown Audible id.');
    const product = record(record(await getJson(`${AUDIBLE}/${id}?${new URLSearchParams({ response_groups: AUDIBLE_GROUPS, image_sizes: '500,1024' })}`)).product);
    if (!product.title) throw new AudioEditError('Audible no longer has that book.');
    const images = record(product.product_images);
    return {
      title: str(product.title, 300) ?? '',
      byline: joinNames(product.authors),
      narrator: joinNames(product.narrators),
      year: yearOf(product.release_date ?? product.issue_date),
      overview: stripHtml(product.publisher_summary ?? product.merchandising_summary)?.slice(0, 4000) ?? null,
      genres: audibleGenres(product.category_ladders),
      cover: str(images['1024'] ?? images['500'], 500),
    };
  }
  if (!/^OL\d+W$/.test(id)) throw new AudioEditError('Unknown Open Library id.');
  const work = record(await getJson(`https://openlibrary.org/works/${id}.json`));
  if (!work.title) throw new AudioEditError('Open Library no longer has that book.');
  const authorKey = str(record(record(array(work.authors)[0]).author).key, 64);
  const author = authorKey && /^\/authors\/OL\d+A$/.test(authorKey) ? str(record(await getJson(`https://openlibrary.org${authorKey}.json`).catch(() => null)).name, 200) : null;
  const description = typeof work.description === 'string' ? work.description : str(record(work.description).value, 8000);
  const cover = array(work.covers).find(value => typeof value === 'number' && value > 0);
  const firstYear = yearOf(work.first_publish_date);
  return {
    title: [str(work.title, 300), str(work.subtitle, 200)].filter(Boolean).join(': '),
    byline: author,
    year: firstYear,
    // Open Library descriptions often end with a "([source][1])" link list in Markdown.
    overview: description ? description.replace(/\r\n/g, '\n').split(/\n-{3,}\n|\n\(\[source\]/)[0]!.trim().slice(0, 4000) || null : null,
    genres: array(work.subjects).map(subject => str(subject, 40)).filter((subject): subject is string => !!subject && !/[=:]/.test(subject)).slice(0, 6),
    cover: cover ? `https://covers.openlibrary.org/b/id/${cover}-L.jpg` : null,
  };
}

// ---- Covers -----------------------------------------------------------------

const coverHost = (host: string) => COVER_HOST.test(host);
/** Hosts whose pictures the admin pages may preview: the cover services, and the movie and show artwork sources. */
const previewHost = (host: string) => COVER_HOST.test(host) || IMAGE_HOSTS.has(host);

/** A cover from one of the trusted hosts, checked to really be an image; null when there isn't one. */
export async function fetchCover(url: string, timeoutMs = 30_000, allowed: (host: string) => boolean = coverHost): Promise<Buffer | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !allowed(parsed.hostname)) return null;
  const response = await politeFetch(parsed, { Accept: 'image/*' }, timeoutMs);
  if (!response) throw new NetworkError(`${parsed.hostname} unreachable (cover)`);
  const finalUrl = new URL(response.url || parsed.href);
  if (!response.ok || finalUrl.protocol !== 'https:' || !allowed(finalUrl.hostname) || Number(response.headers.get('content-length')) > MAX_COVER_BYTES) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  // Open Library answers a missing cover with a 1×1 GIF, which isn't an image Kino takes.
  if (!bytes.length || bytes.length > MAX_COVER_BYTES || !imageExtension(bytes)) return null;
  return bytes;
}

/**
 * A search result's or artwork choice's picture, for an admin page to show:
 * the page itself may only load images from Kino.
 */
export function fetchPreview(url: string): Promise<Buffer | null> {
  return fetchCover(url, 10_000, previewHost);
}

/** Saves image bytes as an album's or book's cover (re-encoded by ffmpeg, never stored as sent); returns its name. */
export async function storeCover(ffmpegPath: string, artDir: string, kind: AudioKind, id: number, bytes: Buffer): Promise<string> {
  const extension = imageExtension(bytes);
  if (!extension || bytes.length > MAX_COVER_BYTES) throw new AudioEditError('Use a JPEG, PNG or WebP image up to 15 MB.');
  await fs.mkdir(artDir, { recursive: true });
  const base = `${kind}-${id}`;
  const output = path.join(artDir, `${base}.out.jpg`);
  try {
    // The image goes to ffmpeg on stdin; only its re-encoding is written, the size Kino keeps covers at.
    if (!(await reencodeImage(ffmpegPath, extension, bytes, output, { jpeg: true, maxWidth: 1000 }))) throw new AudioEditError("Kino couldn't read that image. Try another.");
    const hash = createHash('sha256').update(await fs.readFile(output)).digest('hex').slice(0, 12);
    const name = `${base}.${hash}.jpg`;
    await fs.rename(output, path.join(artDir, name));
    for (const entry of await fs.readdir(artDir)) if (entry !== name && entry.startsWith(`${base}.`)) await fs.rm(path.join(artDir, entry), { force: true });
    return name;
  } finally {
    await fs.rm(output, { force: true });
  }
}

// ---- Edits ------------------------------------------------------------------

const TABLE: Record<AudioKind, 'albums' | 'books'> = { album: 'albums', book: 'books' };

export function readAudioEdits(db: Db, kind: AudioKind, id: number): AudioEdits {
  const row = db.prepare(`SELECT edits FROM ${TABLE[kind]} WHERE id = ?`).get(id) as { edits: string | null } | undefined;
  if (!row?.edits) return {};
  try {
    const parsed = JSON.parse(row.edits) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as AudioEdits) : {};
  } catch {
    return {};
  }
}

const text = (value: unknown, max: number, name: string): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new AudioEditError(`${name} must be text.`);
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length > max) throw new AudioEditError(`${name} can be at most ${max} characters.`);
  return trimmed || null;
};

/** Checks submitted fields; only those present change. */
export function cleanAudioEdits(kind: AudioKind, body: Record<string, unknown>): AudioEdits {
  const edits: AudioEdits = {};
  for (const key of Object.keys(body)) if (!EDITABLE[kind].includes(key as keyof AudioEdits)) throw new AudioEditError(`${key} can't be changed here.`);
  if ('title' in body) {
    const title = text(body.title, 300, 'Title');
    if (!title) throw new AudioEditError('A title is needed.');
    edits.title = title;
  }
  if ('author' in body) edits.author = text(body.author, 300, 'Author');
  if ('narrator' in body) edits.narrator = text(body.narrator, 300, 'Narrator');
  if ('overview' in body) edits.overview = text(body.overview, 4000, 'Description');
  if ('year' in body) {
    const year = body.year === null || body.year === '' ? null : Number(body.year);
    if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 2100)) throw new AudioEditError('Year must be between 1000 and 2100.');
    edits.year = year;
  }
  if ('genres' in body) {
    if (!Array.isArray(body.genres) || body.genres.length > 12) throw new AudioEditError('Genres must be a list of up to 12.');
    edits.genres = [...new Set(body.genres.map(genre => text(genre, 40, 'A genre')).filter((genre): genre is string => !!genre))];
  }
  return edits;
}

/** Adds to the row's edits (an `undefined` value forgets one) and writes them over its columns. */
export function saveAudioEdits(db: Db, kind: AudioKind, id: number, changes: Partial<Record<keyof AudioEdits, unknown>>): AudioEdits {
  const edits = { ...readAudioEdits(db, kind, id), ...changes } as Record<string, unknown>;
  for (const key of Object.keys(edits)) if (edits[key] === undefined) delete edits[key];
  db.prepare(`UPDATE ${TABLE[kind]} SET edits = ? WHERE id = ?`).run(Object.keys(edits).length ? JSON.stringify(edits) : null, id);
  applyAudioEdits(db, kind, id);
  return edits as AudioEdits;
}

/** Writes a row's edits over what its files said. */
export function applyAudioEdits(db: Db, kind: AudioKind, id: number): void {
  const edits = readAudioEdits(db, kind, id);
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const set = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  if (edits.title !== undefined && kind === 'book') {
    set('title', edits.title);
    set('sort_title', sortTitle(edits.title));
  }
  if (edits.author !== undefined && kind === 'book') set('author', edits.author);
  if (edits.narrator !== undefined && kind === 'book') set('narrator', edits.narrator);
  if (edits.overview !== undefined && kind === 'book') set('overview', edits.overview);
  if (edits.year !== undefined) set('year', edits.year);
  if (edits.genres !== undefined) set('genres', edits.genres.length ? JSON.stringify(edits.genres) : null);
  if (edits.cover !== undefined) set('cover', edits.cover);
  if (sets.length) db.prepare(`UPDATE ${TABLE[kind]} SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
}

/** After a scan: every edited album or book in the library gets its edits back. */
export function applyLibraryEdits(db: Db, kind: AudioKind, libraryId: number): void {
  for (const row of db.prepare(`SELECT id FROM ${TABLE[kind]} WHERE library_id = ? AND edits IS NOT NULL`).all(libraryId) as { id: number }[]) applyAudioEdits(db, kind, row.id);
}

/**
 * Forgets every edit and has the next scan read the files again: details,
 * and the cover from the folder or the files' own artwork.
 */
export function forgetAudioEdits(db: Db, kind: AudioKind, id: number): void {
  if (kind === 'album') {
    db.prepare('UPDATE albums SET edits = NULL, year = NULL, genres = NULL, cover = NULL WHERE id = ?').run(id);
    db.prepare('UPDATE tracks SET mtime = -1 WHERE album_id = ?').run(id);
  } else {
    db.prepare('UPDATE books SET edits = NULL, cover = NULL WHERE id = ?').run(id);
    db.prepare('UPDATE book_files SET mtime = -1 WHERE book_id = ?').run(id);
  }
}

/** Uses a chosen match: its details where it has them, and its cover. */
export async function applyMatch(db: Db, options: { ffmpegPath: string | null; artDir: string }, kind: AudioKind, id: number, source: AudioSource, sourceId: string): Promise<void> {
  if (!SOURCES[kind].includes(source)) throw new AudioEditError('Choose a result from the list.');
  const details = await audioDetails(source, sourceId);
  const changes: Partial<Record<keyof AudioEdits, unknown>> = { match: { source, id: sourceId } };
  if (details.year) changes.year = details.year;
  if (details.genres.length) changes.genres = details.genres;
  if (kind === 'book') {
    if (details.title) changes.title = details.title;
    if (details.byline) changes.author = details.byline;
    if (details.narrator) changes.narrator = details.narrator;
    if (details.overview) changes.overview = details.overview;
  }
  if (details.cover && options.ffmpegPath) {
    // The details are worth keeping even when the cover can't be had.
    try {
      const bytes = await fetchCover(details.cover);
      if (bytes) changes.cover = await storeCover(options.ffmpegPath, options.artDir, kind, id, bytes);
    } catch (error) {
      console.warn(`[audio] cover for ${kind} ${id} from ${LABELS[source]}: ${(error as Error).message}`);
    }
  }
  saveAudioEdits(db, kind, id, changes);
}
