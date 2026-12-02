/**
 * What each user may see: an optional list of libraries and an optional
 * highest age rating.
 *
 * Restrictions are enforced in SQL. {@link scopeSql} turns a user into a
 * condition on the `items i` / `items s` (parent show) aliases that every
 * catalog query appends, so lists, search, genres and home rows can never
 * show a hidden title, and {@link canAccess} guards everything addressed by
 * id (streams, playback, subtitles, progress). The condition is built only
 * from integers (library ids and a rating level), never from text a user
 * typed, so it cannot carry an injection.
 *
 * Ratings map to levels across the US film and TV scales. A title with no
 * known rating is hidden from a rating-limited user: unknown is not safe.
 */
import type { User } from './auth.ts';
import type { Db } from './db.ts';

export const RATING_LEVELS: Record<string, number> = {
  G: 1, 'TV-Y': 1, 'TV-Y7': 1, 'TV-G': 1,
  PG: 2, 'TV-PG': 2,
  'PG-13': 3, 'TV-14': 3,
  R: 4, 'TV-MA': 4,
  'NC-17': 5,
};

/** The ratings an admin can choose as a limit, lowest first. */
export const RATING_LIMITS = ['G', 'PG', 'PG-13', 'R', 'NC-17'] as const;

const LEVEL_SQL = `CASE UPPER(TRIM(COALESCE(i.content_rating, s.content_rating, ''))) ${Object.entries(RATING_LEVELS)
  .map(([rating, level]) => `WHEN '${rating}' THEN ${level}`)
  .join(' ')} ELSE 0 END`;

/** An SQL condition (starting with ` AND`, or empty) limiting `items i` to what `user` may see. */
export function scopeSql(user: User): string {
  if (user.isAdmin) return '';
  let sql = '';
  if (user.libraries) {
    const ids = user.libraries.filter(id => Number.isSafeInteger(id) && id > 0);
    sql += ids.length ? ` AND i.library_id IN (${ids.join(',')})` : ' AND 0';
  }
  const level = user.maxRating ? RATING_LEVELS[user.maxRating] : undefined;
  if (user.maxRating) sql += level ? ` AND (${LEVEL_SQL}) BETWEEN 1 AND ${level}` : ' AND 0';
  return sql;
}

/** Whether `user` may see the movie, show, or episode with this id. */
export function canAccess(db: Db, user: User, itemId: number): boolean {
  return !!db.prepare(`SELECT 1 FROM items i LEFT JOIN items s ON s.id = i.parent_id WHERE i.id = ?${scopeSql(user)}`).get(itemId);
}

/** Whether `user` may see the library with this id at all. */
export function canSeeLibrary(user: User, libraryId: number): boolean {
  return user.isAdmin || !user.libraries || user.libraries.includes(libraryId);
}
