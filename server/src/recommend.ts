/**
 * Picks for one viewer, built from what is in the library:
 * - Recommendations: what they watch says which genres they like (recent,
 *   finished and binged titles count more), and unseen titles are ranked by
 *   how well they fit, with ratings as a tie-breaker.
 * - A seasonal row: Halloween horror in October, holiday films in December,
 *   and so on, found by genre and by words in the title or description.
 */
import type { User } from './auth.ts';
import type { Db } from './db.ts';
import type { ItemView } from './catalog.ts';

/** Watching counts half as much after this many days. */
const HALF_LIFE_DAYS = 120;
/** Under five minutes played is a look, not a watch. */
const MIN_SECONDS = 300;
const ROW_LENGTH = 24;
const MIN_ROW = 4;

export interface Watched {
  /** Last played, in ms. */
  at: number;
  /** Finished (a movie), or any finished episode (a show). */
  done: boolean;
  /** Episodes played, for a show. */
  plays: number;
}

/** What this viewer has watched, by movie or show id. */
export function viewingHistory(db: Db, viewer: User): Map<number, Watched> {
  const rows = db.prepare(
    `SELECT COALESCE(i.parent_id, i.id) AS id, MAX(p.updated_at) AS at, MAX(p.watched) AS done, COUNT(*) AS plays
     FROM progress p JOIN items i ON i.id = p.item_id
     WHERE p.user_id = ? AND (p.watched = 1 OR p.position >= ${MIN_SECONDS})
     GROUP BY COALESCE(i.parent_id, i.id)`,
  ).all(viewer.id) as { id: number; at: number; done: number; plays: number }[];
  return new Map(rows.map(row => [row.id, { at: row.at, done: !!row.done, plays: row.plays }]));
}

const untouched = (item: ItemView, history: Map<number, Watched>) => !history.has(item.id) && (item.kind === 'show' ? item.unwatched === undefined || item.unwatched === item.episodeCount : !item.progress);

/** How much this viewer likes each genre, the favorite being 1. */
export function genreTaste(titles: ItemView[], history: Map<number, Watched>, now = Date.now()): Map<string, number> {
  const taste = new Map<string, number>();
  const add = (item: ItemView, weight: number) => {
    if (!item.genres.length) return;
    const share = weight / Math.sqrt(item.genres.length);
    for (const genre of item.genres) taste.set(genre, (taste.get(genre) ?? 0) + share);
  };
  for (const item of titles) {
    const watched = history.get(item.id);
    // A favorite is the clearest sign of taste there is.
    if (item.favorite) add(item, 1.2);
    if (watched) {
      const days = Math.max(0, now - watched.at) / 86_400_000;
      const engaged = (watched.done ? 1 : 0.6) * (item.kind === 'show' ? 1 + Math.min(watched.plays, 10) / 10 : 1);
      add(item, engaged * 0.5 ** (days / HALF_LIFE_DAYS));
    } else if (item.inList) {
      // Saving something for later says a little about taste too.
      add(item, 0.35);
    }
  }
  const top = Math.max(0, ...taste.values());
  if (top > 0) for (const [genre, weight] of taste) taste.set(genre, weight / top);
  return taste;
}

/** A number from 0 to 1 that is the same for an item all day. */
function daily(id: number, day: number): number {
  let state = (id * 2_654_435_761 + day * 40_503) >>> 0;
  state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
  state = Math.imul(state ^ (state >>> 12), 0x297a2d39) >>> 0;
  return ((state ^ (state >>> 15)) >>> 0) / 4_294_967_296;
}

export interface Picks {
  items: ItemView[];
  /** Why, in a few words: "Because you like Horror and Thriller". */
  note: string;
}

/**
 * Unseen titles from `candidates` that fit this viewer's taste, best first.
 * Null until they've watched something with genres. A little daily variety
 * keeps the row from being the same every visit.
 */
export function recommend(candidates: ItemView[], titles: ItemView[], history: Map<number, Watched>, now = Date.now(), limit = ROW_LENGTH): Picks | null {
  const taste = genreTaste(titles, history, now);
  if (!taste.size) return null;
  const day = Math.floor(now / 86_400_000);
  const ranked = candidates
    .filter(item => item.kind !== 'episode' && !item.inList && !item.favorite && untouched(item, history) && item.genres.length)
    .flatMap(item => {
      const fit = item.genres.reduce((sum, genre) => sum + (taste.get(genre) ?? 0), 0) / Math.sqrt(item.genres.length);
      if (fit <= 0.15) return [];
      const quality = Math.max(-0.5, Math.min(1, ((item.rating ?? 6.2) - 6.2) / 2.5));
      return [{ item, score: fit + 0.3 * quality + 0.25 * daily(item.id, day) }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.item);
  if (ranked.length < MIN_ROW) return null;
  const favorites = [...taste].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([genre]) => genre);
  return { items: ranked, note: `Because you like ${favorites.join(' and ')}` };
}

interface Season {
  /** Months it runs, 1 to 12. */
  months: number[];
  title: string;
  /** Words in a title or description that place it in the season. */
  words: RegExp;
  genres: string[];
  /** Only titles with one of the words; the genres alone are too broad. */
  wordsRequired?: boolean;
  minRating?: number;
}

const SEASONS: Season[] = [
  { months: [1], title: 'Cold winter nights', words: /\b(winter|snow\w*|blizzard|frozen|freez\w*|arctic|antarctic|avalanche|ice)\b/i, genres: ['Mystery'], wordsRequired: true },
  { months: [2], title: 'Date night', words: /\b(valentine'?s?|love|lovers|romance|romantic|wedding|first date|soulmates?)\b/i, genres: ['Romance'] },
  { months: [3], title: 'Award winners', words: /\b(oscars?|academy awards?|award-winning|golden globe|palme d'or)\b/i, genres: ['Drama', 'History'], minRating: 7.6 },
  { months: [4, 5], title: 'Spring adventures', words: /\b(spring|road trip|journey|quest|expedition|island|treasure)\b/i, genres: ['Adventure'] },
  { months: [6, 7, 8], title: 'Summer blockbusters', words: /\b(summer|beach|vacation|holiday camp|summer camp|shark|surf\w*)\b/i, genres: ['Action', 'Adventure', 'Science Fiction'], minRating: 6.5 },
  { months: [9], title: 'Back to school', words: /\b(school|college|high school|teachers?|students?|campus|graduat\w*|prom|dorm)\b/i, genres: [], wordsRequired: true },
  { months: [10], title: 'Halloween frights', words: /\b(halloween|haunt\w*|ghost\w*|witch\w*|zombie\w*|vampire\w*|demons?|possess\w*|slasher|exorcis\w*|werewol\w*|monsters?)\b/i, genres: ['Horror'] },
  { months: [11], title: 'Thanksgiving with the family', words: /\b(thanksgiving|family|families|reunion|homecoming|grandm\w*|grandp\w*)\b/i, genres: ['Family', 'Animation'] },
  { months: [12], title: 'Holiday favorites', words: /\b(christmas|xmas|santa|noel|elves|elf|grinch|snowm[ae]n|mistletoe|reindeer|hanukkah|nativity|holiday season|new year'?s eve)\b/i, genres: ['Family'], wordsRequired: true },
];

export interface SeasonalRow {
  title: string;
  note: string;
  items: ItemView[];
}

/** The row for the time of year, or null when the library has too little for it. */
export function seasonal(candidates: ItemView[], date = new Date(), limit = ROW_LENGTH): SeasonalRow | null {
  const month = date.getMonth() + 1;
  const season = SEASONS.find(entry => entry.months.includes(month));
  if (!season) return null;
  const day = Math.floor(date.getTime() / 86_400_000);
  const ranked = candidates
    .filter(item => item.kind !== 'episode' && (!season.minRating || (item.rating ?? 0) >= season.minRating))
    .flatMap(item => {
      const inTitle = season.words.test(item.title);
      const inOverview = !!item.overview && season.words.test(item.overview);
      const genres = item.genres.filter(genre => season.genres.includes(genre)).length;
      if (season.wordsRequired && !inTitle && !inOverview) return [];
      const score = (inTitle ? 3 : 0) + (inOverview ? 2 : 0) + genres;
      if (!score) return [];
      return [{ item, score: score + ((item.rating ?? 6) - 6) / 4 + 0.6 * daily(item.id, day) }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.item);
  if (ranked.length < MIN_ROW) return null;
  return { title: season.title, note: `For ${date.toLocaleString('en', { month: 'long' })}`, items: ranked };
}
