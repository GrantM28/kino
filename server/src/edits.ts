/**
 * Metadata an admin set by hand on a movie, show or episode: the title,
 * year, description, genres and so on, and any artwork they chose, uploaded
 * or removed. Each edit is kept in the item's `edits` column and written
 * back after every refresh, so a lookup never undoes it. Fix match clears
 * them, since a new match means the old corrections were for the wrong title.
 */
import type { Db } from './db.ts';
import { sortTitle } from './parse.ts';

export const ARTWORK_TYPES = ['poster', 'backdrop', 'logo'] as const;
export type ImageType = (typeof ARTWORK_TYPES)[number];

export interface FieldEdits {
  title?: string;
  year?: number | null;
  overview?: string | null;
  tagline?: string | null;
  genres?: string[];
  rating?: number | null;
  contentRating?: string | null;
}

/** Image edits: a file name in the image folder, or null for "none". */
export type Edits = FieldEdits & Partial<Record<ImageType, string | null>>;

export class EditError extends Error {}

export const FIELD_NAMES: (keyof FieldEdits)[] = ['title', 'year', 'overview', 'tagline', 'genres', 'rating', 'contentRating'];

/** Which fields each kind can edit; an episode has no year, genres, rating or tagline of its own. */
const FIELDS: Record<'movie' | 'show' | 'episode', (keyof FieldEdits)[]> = {
  movie: ['title', 'year', 'overview', 'tagline', 'genres', 'rating', 'contentRating'],
  show: ['title', 'year', 'overview', 'tagline', 'genres', 'rating', 'contentRating'],
  episode: ['title', 'overview'],
};

/** Images each kind has: an episode's "poster" is its thumbnail. */
export const IMAGES_FOR: Record<'movie' | 'show' | 'episode', ImageType[]> = {
  movie: ['poster', 'backdrop', 'logo'],
  show: ['poster', 'backdrop', 'logo'],
  episode: ['poster'],
};

const text = (value: unknown, max: number, name: string): string | null => {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new EditError(`${name} must be text.`);
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (trimmed.length > max) throw new EditError(`${name} can be at most ${max} characters.`);
  return trimmed || null;
};

/** Checks the submitted fields; only the ones present change. */
export function cleanFieldEdits(kind: 'movie' | 'show' | 'episode', body: Record<string, unknown>): FieldEdits {
  const allowed = FIELDS[kind];
  const edits: FieldEdits = {};
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key as keyof FieldEdits)) throw new EditError(`${key} can't be edited here.`);
  }
  if ('title' in body) {
    const title = text(body.title, 200, 'Title');
    if (!title) throw new EditError('A title is needed.');
    edits.title = title;
  }
  if ('year' in body) {
    const year = body.year === null || body.year === '' ? null : Number(body.year);
    if (year !== null && (!Number.isInteger(year) || year < 1870 || year > 2100)) throw new EditError('Year must be between 1870 and 2100.');
    edits.year = year;
  }
  if ('overview' in body) edits.overview = text(body.overview, 4000, 'Description');
  if ('tagline' in body) edits.tagline = text(body.tagline, 300, 'Tagline');
  if ('contentRating' in body) edits.contentRating = text(body.contentRating, 12, 'Age rating');
  if ('rating' in body) {
    const rating = body.rating === null || body.rating === '' ? null : Number(body.rating);
    if (rating !== null && (!Number.isFinite(rating) || rating < 0 || rating > 10)) throw new EditError('Rating must be between 0 and 10.');
    edits.rating = rating === null ? null : Math.round(rating * 10) / 10;
  }
  if ('genres' in body) {
    if (!Array.isArray(body.genres) || body.genres.length > 12) throw new EditError('Genres must be a list of up to 12.');
    const genres = body.genres.map(genre => text(genre, 40, 'A genre'));
    edits.genres = [...new Set(genres.filter((genre): genre is string => !!genre))];
  }
  return edits;
}

export function readEdits(db: Db, itemId: number): Edits {
  const row = db.prepare('SELECT edits FROM items WHERE id = ?').get(itemId) as { edits: string | null } | undefined;
  if (!row?.edits) return {};
  try {
    const parsed = JSON.parse(row.edits) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Edits) : {};
  } catch {
    return {};
  }
}

/** Adds to an item's edits (an `undefined` value forgets that one) and applies them. */
export function saveEdits(db: Db, itemId: number, changes: Partial<Record<keyof Edits, unknown>>): Edits {
  const edits = { ...readEdits(db, itemId), ...changes } as Record<string, unknown>;
  for (const key of Object.keys(edits)) if (edits[key] === undefined) delete edits[key];
  db.prepare('UPDATE items SET edits = ? WHERE id = ?').run(Object.keys(edits).length ? JSON.stringify(edits) : null, itemId);
  applyEdits(db, itemId);
  return edits as Edits;
}

const COLUMNS: Record<keyof Edits, string> = {
  title: 'title', year: 'year', overview: 'overview', tagline: 'tagline', genres: 'genres', rating: 'rating', contentRating: 'content_rating',
  poster: 'poster', backdrop: 'backdrop', logo: 'logo',
};

/** Writes an item's edits over whatever is stored; for a show, its episodes' too. */
export function applyEdits(db: Db, itemId: number): void {
  const ids = [itemId, ...(db.prepare("SELECT id FROM items WHERE parent_id = ? AND kind = 'episode' AND edits IS NOT NULL").all(itemId) as { id: number }[]).map(row => row.id)];
  for (const id of ids) {
    const edits = readEdits(db, id);
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, value] of Object.entries(edits) as [keyof Edits, unknown][]) {
      const column = COLUMNS[key];
      if (!column) continue;
      sets.push(`${column} = ?`);
      values.push(key === 'genres' ? JSON.stringify(value) : (value as string | number | null));
      if (key === 'title' && typeof value === 'string') {
        sets.push('sort_title = ?');
        values.push(sortTitle(value));
      }
    }
    if (sets.length) db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }
}
