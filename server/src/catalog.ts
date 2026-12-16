/**
 * Read-side queries that shape library items for the web app, joined with the
 * requesting user's watch progress.
 */
import path from 'node:path';
import { scopeSql } from './access.ts';
import type { User } from './auth.ts';
import type { Db } from './db.ts';
import type { MediaInfo } from './probe.ts';
import { normalizeTitle } from './providers/types.ts';

/** How the browser can play a file before transcoding exists. */
export type Playability = 'direct' | 'maybe' | 'unsupported';

export interface ItemView {
  id: number;
  kind: 'movie' | 'show' | 'episode';
  title: string;
  year: number | null;
  overview: string | null;
  poster: string | null;
  backdrop: string | null;
  duration: number | null;
  season: number | null;
  episode: number | null;
  showId: number | null;
  showTitle: string | null;
  playable: Playability | null;
  addedAt: number;
  progress: { position: number; duration: number | null; watched: boolean } | null;
  genres: string[];
  rating: number | null;
  contentRating: string | null;
  inList: boolean;
  favorite: boolean;
  /** The title's name as artwork, if it has one. */
  logo: string | null;
  unwatched?: number;
  episodeCount?: number;
}

/** Fields only the detail page needs. */
export interface ItemExtras {
  tagline: string | null;
  cast: { id: number | null; name: string; character: string | null; photo: string | null }[];
  matchLocked: boolean;
}

export interface PersonView {
  id: number;
  name: string;
  photo: string | null;
  birthDate: string | null;
  deathDate: string | null;
  birthplace: string | null;
  bio: string | null;
  bioSource: string | null;
  inLibrary: (ItemView & { character: string | null })[];
  knownFor: { title: string; year: number | null; kind: 'movie' | 'show' }[];
}

interface Row {
  id: number;
  kind: 'movie' | 'show' | 'episode';
  title: string;
  year: number | null;
  overview: string | null;
  poster: string | null;
  backdrop: string | null;
  duration: number | null;
  season: number | null;
  episode: number | null;
  parent_id: number | null;
  path: string | null;
  added_at: number;
  show_title?: string | null;
  show_poster?: string | null;
  show_backdrop?: string | null;
  p_position: number | null;
  p_duration: number | null;
  p_watched: number | null;
  genres: string | null;
  rating: number | null;
  content_rating: string | null;
  in_list: number;
  favorite: number;
  logo: string | null;
  unwatched?: number;
  episode_count?: number;
}

const SELECT = `
  SELECT i.id, i.kind, i.title, i.year, i.overview, i.poster, i.backdrop, i.duration, i.season, i.episode, i.parent_id, i.path, i.added_at,
         s.title AS show_title, s.poster AS show_poster, s.backdrop AS show_backdrop,
         p.position AS p_position, p.duration AS p_duration, p.watched AS p_watched,
         COALESCE(i.genres, s.genres) AS genres, COALESCE(i.rating, s.rating) AS rating, COALESCE(i.content_rating, s.content_rating) AS content_rating,
         EXISTS (SELECT 1 FROM my_list m WHERE m.user_id = :user AND m.item_id = i.id) AS in_list,
         EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = :user AND f.item_id = i.id) AS favorite, i.logo
  FROM items i
  LEFT JOIN items s ON s.id = i.parent_id
  LEFT JOIN progress p ON p.item_id = i.id AND p.user_id = :user`;

const SHOW_COUNTS = `,
  (SELECT COUNT(*) FROM items e WHERE e.parent_id = i.id) AS episode_count,
  (SELECT COUNT(*) FROM items e LEFT JOIN progress ep ON ep.item_id = e.id AND ep.user_id = :user
     WHERE e.parent_id = i.id AND COALESCE(ep.watched, 0) = 0) AS unwatched`;

const image = (name: string | null | undefined): string | null => (name ? `/api/images/${encodeURIComponent(name)}` : null);

/** A person's photo URL, carrying the photo's content hash so a new photo gets a new URL. */
const personPhotoUrl = (id: number, photo: string | null): string | null => {
  if (!photo) return null;
  const version = /\.([0-9a-f]{12})\.\w+$/.exec(photo)?.[1];
  return `/api/people/${id}/photo${version ? `?v=${version}` : ''}`;
};

export function playability(file: string | null): Playability | null {
  if (!file) return null;
  const extension = path.extname(file).toLowerCase();
  if (['.mp4', '.m4v', '.webm', '.mov'].includes(extension)) return 'direct';
  if (extension === '.mkv') return 'maybe';
  return 'unsupported';
}

function parseList(json: string | null): string[] {
  try {
    const value: unknown = json ? JSON.parse(json) : [];
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function view(row: Row): ItemView {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    year: row.year,
    overview: row.overview,
    poster: image(row.poster ?? (row.kind === 'episode' ? row.show_poster : null)),
    backdrop: image(row.backdrop ?? row.show_backdrop),
    duration: row.duration,
    season: row.season,
    episode: row.episode,
    showId: row.kind === 'episode' ? row.parent_id : null,
    showTitle: row.show_title ?? null,
    playable: playability(row.path),
    addedAt: row.added_at,
    progress: row.p_position === null ? null : { position: row.p_position, duration: row.p_duration, watched: row.p_watched === 1 },
    genres: parseList(row.genres),
    rating: row.rating,
    contentRating: row.content_rating,
    inList: row.in_list === 1,
    favorite: row.favorite === 1,
    logo: image(row.logo),
    ...(row.kind === 'show' ? { unwatched: row.unwatched ?? 0, episodeCount: row.episode_count ?? 0 } : {}),
  };
}

export function libraryItems(db: Db, viewer: User, libraryId: number): ItemView[] {
  return (db.prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.library_id = :library AND i.kind IN ('movie', 'show')${scopeSql(viewer)} ORDER BY i.sort_title, i.year`).all({ user: viewer.id, library: libraryId }) as unknown as Row[]).map(view);
}

/** Every movie and show this viewer may see, for building their recommendations. */
export function allTitles(db: Db, viewer: User): ItemView[] {
  return (db.prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind IN ('movie', 'show')${scopeSql(viewer)}`).all({ user: viewer.id }) as unknown as Row[]).map(view);
}

/**
 * A fresh random handful for the home banner on every visit: titles with a
 * backdrop, those with a description first, so the banner has something to say.
 */
export function featured(db: Db, viewer: User, limit = 8): ItemView[] {
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind IN ('movie', 'show') AND i.backdrop IS NOT NULL${scopeSql(viewer)} ORDER BY i.overview IS NULL, RANDOM() LIMIT :limit`)
    .all({ user: viewer.id, limit }) as unknown as Row[]).map(view);
}

export function getItem(db: Db, viewer: User, id: number): ItemView | null {
  const row = db.prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.id = :id${scopeSql(viewer)}`).get({ user: viewer.id, id }) as Row | undefined;
  return row ? view(row) : null;
}

export function itemExtras(db: Db, id: number): ItemExtras {
  const row = db.prepare('SELECT tagline, cast_members, match_locked FROM items WHERE id = ?').get(id) as { tagline: string | null; cast_members: string | null; match_locked: number } | undefined;
  const linked = db.prepare('SELECT p.id, p.name, p.photo, ip.character FROM item_people ip JOIN people p ON p.id = ip.person_id WHERE ip.item_id = ? ORDER BY ip.position').all(id) as
    { id: number; name: string; photo: string | null; character: string | null }[];
  if (linked.length) {
    return {
      tagline: row?.tagline ?? null,
      cast: linked.map(person => ({ id: person.id, name: person.name, character: person.character, photo: personPhotoUrl(person.id, person.photo) })),
      matchLocked: row?.match_locked === 1,
    };
  }
  // Titles looked up before people were linked keep their plain cast list until refreshed.
  let cast: ItemExtras['cast'] = [];
  try {
    const value: unknown = row?.cast_members ? JSON.parse(row.cast_members) : [];
    if (Array.isArray(value)) {
      cast = value
        .filter((member): member is { name: string; character?: string | null } => !!member && typeof member === 'object' && typeof (member as { name?: unknown }).name === 'string')
        .map(member => ({ id: null, name: member.name, character: typeof member.character === 'string' ? member.character : null, photo: null }));
    }
  } catch {
    cast = [];
  }
  return { tagline: row?.tagline ?? null, cast, matchLocked: row?.match_locked === 1 };
}

/** The titles a person appears in that `viewer` may see, as top-level movies and shows. */
function personTitles(db: Db, viewer: User, personId: number): { id: number; character: string | null }[] {
  const rows = db.prepare(
    `SELECT COALESCE(i.parent_id, i.id) AS id, ip.character FROM item_people ip JOIN items i ON i.id = ip.item_id LEFT JOIN items s ON s.id = i.parent_id
     WHERE ip.person_id = ?${scopeSql(viewer)} ORDER BY i.year DESC`,
  ).all(personId) as { id: number; character: string | null }[];
  const seen = new Set<number>();
  return rows.filter(row => !seen.has(row.id) && seen.add(row.id));
}

/** Whether `viewer` may see this person: only through a title they may see. */
export function canSeePerson(db: Db, viewer: User, personId: number): boolean {
  return personTitles(db, viewer, personId).length > 0;
}

export function personPhoto(db: Db, personId: number): string | null {
  return (db.prepare('SELECT photo FROM people WHERE id = ?').get(personId) as { photo: string | null } | undefined)?.photo ?? null;
}

export function getPerson(db: Db, viewer: User, personId: number): PersonView | null {
  const row = db.prepare('SELECT id, name, photo, birth_date, death_date, birthplace, bio, bio_source, known_for FROM people WHERE id = ?').get(personId) as {
    id: number; name: string; photo: string | null; birth_date: string | null; death_date: string | null; birthplace: string | null; bio: string | null; bio_source: string | null; known_for: string | null;
  } | undefined;
  if (!row) return null;
  const titles = personTitles(db, viewer, personId);
  if (!titles.length) return null;
  const inLibrary = titles.flatMap(title => {
    const item = getItem(db, viewer, title.id);
    return item ? [{ ...item, character: title.character }] : [];
  });
  const owned = new Set(inLibrary.map(item => normalizeTitle(item.title)));
  let knownFor: PersonView['knownFor'] = [];
  try {
    const value: unknown = row.known_for ? JSON.parse(row.known_for) : [];
    if (Array.isArray(value)) knownFor = (value as PersonView['knownFor']).filter(work => typeof work?.title === 'string' && !owned.has(normalizeTitle(work.title)));
  } catch {
    knownFor = [];
  }
  return {
    id: row.id,
    name: row.name,
    photo: personPhotoUrl(row.id, row.photo),
    birthDate: row.birth_date,
    deathDate: row.death_date,
    birthplace: row.birthplace,
    bio: row.bio,
    bioSource: row.bio_source,
    inLibrary,
    knownFor,
  };
}

/** Adds an item to the user's list, or takes it off. */
export function setInList(db: Db, userId: number, itemId: number, inList: boolean): void {
  if (inList) db.prepare('INSERT OR IGNORE INTO my_list (user_id, item_id, added_at) VALUES (?, ?, ?)').run(userId, itemId, Date.now());
  else db.prepare('DELETE FROM my_list WHERE user_id = ? AND item_id = ?').run(userId, itemId);
}

export function setFavorite(db: Db, userId: number, itemId: number, favorite: boolean): void {
  if (favorite) db.prepare('INSERT OR IGNORE INTO favorites (user_id, item_id, added_at) VALUES (?, ?, ?)').run(userId, itemId, Date.now());
  else db.prepare('DELETE FROM favorites WHERE user_id = ? AND item_id = ?').run(userId, itemId);
}

export function favorites(db: Db, viewer: User, limit = 60): ItemView[] {
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} JOIN favorites fav ON fav.item_id = i.id AND fav.user_id = :user WHERE 1${scopeSql(viewer)} ORDER BY fav.added_at DESC LIMIT :limit`)
    .all({ user: viewer.id, limit }) as unknown as Row[]).map(view);
}

export function myList(db: Db, viewer: User, limit = 60): ItemView[] {
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} JOIN my_list ml ON ml.item_id = i.id AND ml.user_id = :user WHERE 1${scopeSql(viewer)} ORDER BY ml.added_at DESC LIMIT :limit`)
    .all({ user: viewer.id, limit }) as unknown as Row[]).map(view);
}

/** Every genre in the libraries with how many movies and shows have it, most common first. */
export function genreCounts(db: Db, viewer: User): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  const rows = db.prepare(`SELECT i.genres FROM items i LEFT JOIN items s ON s.id = i.parent_id WHERE i.kind IN ('movie', 'show') AND i.genres IS NOT NULL${scopeSql(viewer)}`).all() as { genres: string }[];
  for (const row of rows) {
    for (const genre of parseList(row.genres)) counts.set(genre, (counts.get(genre) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function byGenre(db: Db, viewer: User, genre: string, limit = 200): ItemView[] {
  // Genres are stored as a JSON array of strings, so match the quoted name.
  const pattern = `%${JSON.stringify(genre).replace(/[\\%_]/g, char => '\\' + char)}%`;
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind IN ('movie', 'show') AND i.genres LIKE :pattern ESCAPE '\\'${scopeSql(viewer)} ORDER BY i.sort_title LIMIT :limit`)
    .all({ user: viewer.id, pattern, limit }) as unknown as Row[]).map(view);
}

export function itemPath(db: Db, id: number): string | null {
  const row = db.prepare("SELECT path FROM items WHERE id = ? AND kind != 'show'").get(id) as { path: string } | undefined;
  return row?.path ?? null;
}

export function episodes(db: Db, viewer: User, showId: number): ItemView[] {
  return (db.prepare(`${SELECT} WHERE i.parent_id = :show${scopeSql(viewer)} ORDER BY i.season, i.episode, i.title`).all({ user: viewer.id, show: showId }) as unknown as Row[]).map(view);
}

/** The episode after `episodeId` in its show, crossing into the next season. */
export function nextEpisode(db: Db, viewer: User, episodeId: number): ItemView | null {
  const current = db.prepare("SELECT parent_id, season, episode FROM items WHERE id = ? AND kind = 'episode'").get(episodeId) as { parent_id: number; season: number; episode: number } | undefined;
  if (!current) return null;
  const row = db
    .prepare(`${SELECT} WHERE i.parent_id = :show AND (i.season > :season OR (i.season = :season AND i.episode > :episode))${scopeSql(viewer)} ORDER BY i.season, i.episode LIMIT 1`)
    .get({ user: viewer.id, show: current.parent_id, season: current.season, episode: current.episode }) as Row | undefined;
  return row ? view(row) : null;
}

/**
 * Items started but not finished, plus, for shows where the last thing watched
 * was finished, the episode that comes next ("up next").
 */
export function continueWatching(db: Db, viewer: User, limit = 20): ItemView[] {
  const userId = viewer.id;
  const inProgress = (db.prepare(`${SELECT} WHERE p.watched = 0 AND p.position >= 30${scopeSql(viewer)} ORDER BY p.updated_at DESC LIMIT :limit`).all({ user: userId, limit }) as unknown as Row[]).map(view);
  const finished = db
    .prepare(
      `SELECT i.id, i.parent_id, MAX(p.updated_at) AS at FROM progress p JOIN items i ON i.id = p.item_id
       WHERE p.user_id = ? AND p.watched = 1 AND i.kind = 'episode' GROUP BY i.parent_id ORDER BY at DESC LIMIT ?`,
    )
    .all(userId, limit) as { id: number; parent_id: number; at: number }[];
  const shows = new Set(inProgress.filter(item => item.showId).map(item => item.showId));
  const upNext: ItemView[] = [];
  for (const row of finished) {
    if (shows.has(row.parent_id)) continue;
    const latest = db.prepare(
      `SELECT i.id FROM progress p JOIN items i ON i.id = p.item_id WHERE p.user_id = ? AND i.parent_id = ? AND p.watched = 1 ORDER BY i.season DESC, i.episode DESC LIMIT 1`,
    ).get(userId, row.parent_id) as { id: number };
    const next = nextEpisode(db, viewer, latest.id);
    if (next && !next.progress?.watched) upNext.push(next);
  }
  return [...inProgress, ...upNext].slice(0, limit);
}

/**
 * Shows the viewer has watched some of that got episodes since they last
 * watched one, newest first, each with how many of those they haven't seen.
 */
export function newEpisodes(db: Db, viewer: User, limit = 20): (ItemView & { newEpisodes: number })[] {
  const rows = db.prepare(
    `SELECT e.parent_id AS show_id, COUNT(*) AS fresh, MAX(e.added_at) AS newest
     FROM items e
     JOIN (SELECT w.parent_id AS show_id, MAX(p.updated_at) AS at FROM progress p JOIN items w ON w.id = p.item_id
           WHERE p.user_id = :user AND w.kind = 'episode' GROUP BY w.parent_id) seen ON seen.show_id = e.parent_id
     LEFT JOIN progress pe ON pe.user_id = :user AND pe.item_id = e.id
     WHERE e.kind = 'episode' AND e.added_at > seen.at AND (pe.item_id IS NULL OR pe.watched = 0)
     GROUP BY e.parent_id ORDER BY newest DESC LIMIT :limit`,
  ).all({ user: viewer.id, limit }) as { show_id: number; fresh: number }[];
  return rows.flatMap(row => {
    const show = getItem(db, viewer, row.show_id);
    return show ? [{ ...show, newEpisodes: row.fresh }] : [];
  });
}

/** The audio and subtitle languages a viewer chose for a show (null: no choice; '' subtitles: off). */
export function showTracks(db: Db, userId: number, showId: number): { audioLanguage: string | null; subtitleLanguage: string | null } | null {
  const row = db.prepare('SELECT audio_language, subtitle_language FROM show_tracks WHERE user_id = ? AND show_id = ?').get(userId, showId) as { audio_language: string | null; subtitle_language: string | null } | undefined;
  return row ? { audioLanguage: row.audio_language, subtitleLanguage: row.subtitle_language } : null;
}

/** Saves a viewer's audio or subtitle language for a show; a field left out keeps what was there. */
export function setShowTracks(db: Db, userId: number, showId: number, choice: { audioLanguage?: string; subtitleLanguage?: string }): void {
  db.prepare(
    `INSERT INTO show_tracks (user_id, show_id, audio_language, subtitle_language) VALUES (:user, :show, :audio, :subtitle)
     ON CONFLICT (user_id, show_id) DO UPDATE SET audio_language = COALESCE(:audio, audio_language), subtitle_language = COALESCE(:subtitle, subtitle_language)`,
  ).run({ user: userId, show: showId, audio: choice.audioLanguage ?? null, subtitle: choice.subtitleLanguage ?? null });
}

export function recentlyAdded(db: Db, viewer: User, kind: 'movie' | 'show', limit = 20): ItemView[] {
  if (kind === 'movie') {
    return (db.prepare(`${SELECT} WHERE i.kind = 'movie'${scopeSql(viewer)} ORDER BY i.added_at DESC LIMIT :limit`).all({ user: viewer.id, limit }) as unknown as Row[]).map(view);
  }
  // A show counts as recent when any of its episodes was added recently.
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind = 'show'${scopeSql(viewer)} ORDER BY (SELECT MAX(e.added_at) FROM items e WHERE e.parent_id = i.id) DESC LIMIT :limit`)
    .all({ user: viewer.id, limit }) as unknown as Row[]).map(view);
}

export function search(db: Db, viewer: User, query: string, limit = 40): ItemView[] {
  const pattern = `%${query.replace(/[\\%_]/g, char => '\\' + char)}%`;
  return (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind IN ('movie', 'show') AND i.title LIKE :pattern ESCAPE '\\'${scopeSql(viewer)} ORDER BY i.sort_title LIMIT :limit`)
    .all({ user: viewer.id, pattern, limit }) as unknown as Row[]).map(view);
}

/** Records playback position; past 90% of the runtime counts as watched. */
export function saveProgress(db: Db, userId: number, itemId: number, position: number, duration: number | null): void {
  const watched = duration && duration > 0 && position / duration >= 0.9 ? 1 : 0;
  db.prepare(
    `INSERT INTO progress (user_id, item_id, position, duration, watched, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, item_id) DO UPDATE SET position = excluded.position, duration = COALESCE(excluded.duration, duration), watched = excluded.watched, updated_at = excluded.updated_at`,
  ).run(userId, itemId, position, duration, watched, Date.now());
  if (duration) db.prepare('UPDATE items SET duration = COALESCE(duration, ?) WHERE id = ?').run(duration, itemId);
}

/** Marks an item, or every episode of a show, watched or unwatched. */
export function setWatched(db: Db, userId: number, itemId: number, watched: boolean): void {
  const ids = (db.prepare("SELECT id FROM items WHERE (id = ? AND kind != 'show') OR parent_id = ?").all(itemId, itemId) as { id: number }[]).map(row => row.id);
  const now = Date.now();
  for (const id of ids) {
    if (watched) {
      db.prepare(
        `INSERT INTO progress (user_id, item_id, position, duration, watched, updated_at) VALUES (?, ?, 0, NULL, 1, ?)
         ON CONFLICT (user_id, item_id) DO UPDATE SET position = 0, watched = 1, updated_at = excluded.updated_at`,
      ).run(userId, id, now);
    } else {
      db.prepare('DELETE FROM progress WHERE user_id = ? AND item_id = ?').run(userId, id);
    }
  }
}

export interface PlayableFile {
  id: number;
  path: string;
  title: string;
  mtime: number | null;
  info: MediaInfo | null;
}

/** The file behind a playable item with its probed streams, for playback decisions. */
export function playableFile(db: Db, id: number): PlayableFile | null {
  const row = db.prepare(
    "SELECT i.id, i.path, i.title, i.mtime, i.media_info, i.kind, i.season, i.episode, s.title AS show_title FROM items i LEFT JOIN items s ON s.id = i.parent_id WHERE i.id = ? AND i.kind != 'show'",
  ).get(id) as { id: number; path: string; title: string; mtime: number | null; media_info: string | null; kind: string; season: number | null; episode: number | null; show_title: string | null } | undefined;
  if (!row) return null;
  let info: MediaInfo | null = null;
  try {
    info = row.media_info ? (JSON.parse(row.media_info) as MediaInfo) : null;
  } catch {
    info = null;
  }
  const title = row.kind === 'episode' && row.show_title ? `${row.show_title} S${String(row.season ?? 0).padStart(2, '0')}E${String(row.episode ?? 0).padStart(2, '0')}` : row.title;
  return { id: row.id, path: row.path, title, mtime: row.mtime, info };
}

/**
 * Titles like this one, by shared genres: the overlap of the two genre sets
 * (Jaccard), nudged up for the same kind (movie or show) and for higher
 * ratings. Titles already watched always come after unwatched ones. Restricted titles never
 * appear: candidates come through the viewer's scope like every list.
 */
export function similar(db: Db, viewer: User, itemId: number, limit = 12): ItemView[] {
  const source = getItem(db, viewer, itemId);
  if (!source || source.kind === 'episode' || !source.genres.length) return [];
  const genres = new Set(source.genres);
  const candidates = (db
    .prepare(`${SELECT.replace('FROM items i', SHOW_COUNTS + ' FROM items i')} WHERE i.kind IN ('movie', 'show') AND i.id != :id AND i.genres IS NOT NULL${scopeSql(viewer)}`)
    .all({ user: viewer.id, id: itemId }) as unknown as Row[]).map(view);
  return candidates
    .flatMap(candidate => {
      const shared = candidate.genres.filter(genre => genres.has(genre)).length;
      if (!shared) return [];
      const union = new Set([...candidate.genres, ...genres]).size;
      const watched = candidate.kind === 'show' ? candidate.unwatched === 0 && (candidate.episodeCount ?? 0) > 0 : !!candidate.progress?.watched;
      const score = (shared / union) * 10 + (candidate.kind === source.kind ? 1 : 0) + (candidate.rating ?? 6) / 10;
      return [{ candidate, score, watched }];
    })
    .sort((a, b) => Number(a.watched) - Number(b.watched) || b.score - a.score || a.candidate.title.localeCompare(b.candidate.title))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

/**
 * "Because you watched …": titles like the one this user played most
 * recently, leaving out what they've already finished.
 */
export function becauseYouWatched(db: Db, viewer: User, limit = 20): { basedOn: { id: number; title: string }; items: ItemView[] } | null {
  const latest = db
    .prepare(
      `SELECT COALESCE(i.parent_id, i.id) AS id FROM progress p JOIN items i ON i.id = p.item_id LEFT JOIN items s ON s.id = i.parent_id
       WHERE p.user_id = ?${scopeSql(viewer)} ORDER BY p.updated_at DESC LIMIT 1`,
    )
    .get(viewer.id) as { id: number } | undefined;
  if (!latest) return null;
  const base = getItem(db, viewer, latest.id);
  if (!base) return null;
  const items = similar(db, viewer, base.id, limit * 2)
    .filter(item => (item.kind === 'show' ? !(item.unwatched === 0 && (item.episodeCount ?? 0) > 0) : !item.progress?.watched))
    .slice(0, limit);
  return items.length ? { basedOn: { id: base.id, title: base.title }, items } : null;
}

export interface CollectionView {
  id: number;
  name: string;
  /** The movies in it this viewer may see, in release order. */
  items: ItemView[];
  poster: string | null;
  backdrop: string | null;
}

/**
 * A film series as this viewer sees it: only movies they may see, oldest
 * first. A collection is only worth showing with at least two of them, so
 * with fewer it is null, as if it didn't exist.
 */
export function getCollection(db: Db, viewer: User, id: number): CollectionView | null {
  const row = db.prepare('SELECT id, name FROM collections WHERE id = ?').get(id) as { id: number; name: string } | undefined;
  if (!row) return null;
  const items = (db
    .prepare(`${SELECT} WHERE i.collection_id = :collection AND i.kind = 'movie'${scopeSql(viewer)} ORDER BY i.year IS NULL, i.year, i.sort_title`)
    .all({ user: viewer.id, collection: id }) as unknown as Row[]).map(view);
  if (items.length < 2) return null;
  return { id: row.id, name: row.name, items, poster: items.find(item => item.poster)?.poster ?? null, backdrop: items.find(item => item.backdrop)?.backdrop ?? null };
}

/** The collection a movie belongs to, if the viewer can see it. */
export function collectionFor(db: Db, viewer: User, itemId: number): CollectionView | null {
  const row = db.prepare("SELECT collection_id FROM items WHERE id = ? AND kind = 'movie'").get(itemId) as { collection_id: number | null } | undefined;
  return row?.collection_id ? getCollection(db, viewer, row.collection_id) : null;
}

/** Every collection the viewer can see, by name. */
export function listCollections(db: Db, viewer: User): CollectionView[] {
  const ids = db.prepare('SELECT id FROM collections').all() as { id: number }[];
  return ids
    .map(row => getCollection(db, viewer, row.id))
    .filter((collection): collection is CollectionView => !!collection)
    .sort((a, b) => normalizeTitle(a.name).localeCompare(normalizeTitle(b.name)));
}
