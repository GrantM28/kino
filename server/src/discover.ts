/**
 * A library's Discover tab: rows like the home screen, built from what's in
 * the library and from the charts an online source publishes (TMDB's
 * trending, popular and top rated lists), matched to the titles you have.
 *
 * Charts are fetched in the background and kept for a few hours, so opening
 * a library never waits long on the network; until they arrive, or without
 * a source that has them, the rows that need them are left out.
 */
import type { Db } from './db.ts';
import type { User } from './auth.ts';
import { allTitles, continueWatching, type ItemView, libraryItems } from './catalog.ts';
import { normalizeTitle } from './matching.ts';
import type { MetadataService } from './metadata.ts';
import { recommend, seasonal, viewingHistory } from './recommend.ts';
import type { ChartEntry, ChartName, Kind } from './providers/types.ts';

const CHART_HOURS = 6;
const RETRY_MINUTES = 15;
/** Pages of 20 to fetch: the deeper the list, the more of a big library it can find. */
const CHART_PAGES: Record<ChartName, number> = { trending: 5, popular: 10, topRated: 25 };
const ROW_LENGTH = 24;
/** Fewer matches than this and a chart's row isn't worth showing. */
const MIN_ROW = 4;

interface Cached {
  at: number;
  chart: { source: string; entries: ChartEntry[] } | null;
}

/** Fetches charts and keeps them; one fetch at a time per chart. */
export class Charts {
  private cache = new Map<string, Cached>();
  private pending = new Map<string, Promise<void>>();

  private metadata: MetadataService;
  private now: () => number;

  constructor(metadata: MetadataService, now: () => number = Date.now) {
    this.metadata = metadata;
    this.now = now;
  }

  /** The chart if it's fresh, else null and a fetch starts in the background. */
  peek(kind: Kind, name: ChartName): { source: string; entries: ChartEntry[] } | null | 'pending' {
    const key = `${kind}:${name}`;
    const cached = this.cache.get(key);
    const age = cached ? this.now() - cached.at : Infinity;
    const fresh = cached && age < (cached.chart ? CHART_HOURS * 3_600_000 : RETRY_MINUTES * 60_000);
    if (!fresh) this.refresh(key, kind, name);
    if (cached) return cached.chart;
    return this.pending.has(key) ? 'pending' : null;
  }

  /** Forgets every chart, so the next visit fetches them with the current sources. */
  clear(): void {
    this.cache.clear();
  }

  /** Resolves once every fetch started so far has finished; for tests. */
  async settled(): Promise<void> {
    await Promise.all(this.pending.values());
  }

  private refresh(key: string, kind: Kind, name: ChartName): void {
    if (this.pending.has(key)) return;
    const run = this.metadata
      .chart(kind, name, CHART_PAGES[name])
      .then(chart => {
        this.cache.set(key, { at: this.now(), chart });
      })
      .catch(error => {
        console.warn(`[charts] ${name} ${kind}s: ${(error as Error).message}`);
        // Keep an older copy if there is one; try again in a few minutes.
        const old = this.cache.get(key);
        this.cache.set(key, { at: this.now() - CHART_HOURS * 3_600_000 + RETRY_MINUTES * 60_000, chart: old?.chart ?? null });
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, run);
  }
}

export interface DiscoverRow {
  id: string;
  title: string;
  /** Where the ranking came from, shown beside the title. */
  note?: string;
  /** Wide cards with progress, rather than posters. */
  wide?: boolean;
  /** The genre a row is, for its "See all" link. */
  genre?: string;
  items: ItemView[];
}

export interface Discover {
  rows: DiscoverRow[];
  /** True while a chart is still being fetched for the first time; ask again shortly. */
  chartsPending: boolean;
}

const unwatched = (item: ItemView) => (item.kind === 'show' ? (item.unwatched ?? 1) > 0 : !item.progress?.watched);

/** A shuffle that stays the same all day, so the row doesn't change on every visit. */
function dailyShuffle<T>(list: T[], seed: number): T[] {
  let state = seed % 2_147_483_647 || 1;
  const next = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const copy = [...list];
  for (let at = copy.length - 1; at > 0; at--) {
    const other = Math.floor(next() * (at + 1));
    [copy[at], copy[other]] = [copy[other]!, copy[at]!];
  }
  return copy;
}

/** Finds a chart's titles in the library: by TMDB id, then by title and year. */
export function matchChart(entries: ChartEntry[], items: ItemView[], tmdbIds: Map<number, number>): ItemView[] {
  const byId = new Map(items.map(item => [item.id, item]));
  const byTmdb = new Map<string, ItemView>();
  for (const [itemId, tmdbId] of tmdbIds) {
    const item = byId.get(itemId);
    if (item) byTmdb.set(String(tmdbId), item);
  }
  const byTitle = new Map<string, ItemView>();
  for (const item of items) {
    const key = `${normalizeTitle(item.title)}|${item.year ?? ''}`;
    if (!byTitle.has(key)) byTitle.set(key, item);
  }
  const find = (title: string | null, year: number | null) => (title ? byTitle.get(`${normalizeTitle(title)}|${year ?? ''}`) : undefined);
  const found: ItemView[] = [];
  const seen = new Set<number>();
  for (const entry of entries) {
    const item =
      byTmdb.get(entry.id) ??
      find(entry.title, entry.year) ??
      find(entry.originalTitle, entry.year) ??
      // A film's year differs by one between sources when it premiered late in a year.
      (entry.year ? find(entry.title, entry.year - 1) ?? find(entry.title, entry.year + 1) : undefined);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      found.push(item);
    }
  }
  return found;
}

export function discoverRows(db: Db, viewer: User, libraryId: number, kind: Kind, charts: Charts, now = Date.now()): Discover {
  const items = libraryItems(db, viewer, libraryId);
  const inLibrary = new Set(items.map(item => item.id));
  const tmdbIds = new Map(
    (db.prepare("SELECT id, tmdb_id FROM items WHERE library_id = ? AND kind IN ('movie', 'show') AND tmdb_id IS NOT NULL").all(libraryId) as { id: number; tmdb_id: number }[])
      .map(row => [row.id, row.tmdb_id]),
  );
  const rows: DiscoverRow[] = [];
  let chartsPending = false;
  const chartRow = (id: string, name: ChartName, title: string, pick: (found: ItemView[]) => ItemView[] = found => found) => {
    const chart = charts.peek(kind, name);
    if (chart === 'pending') {
      chartsPending = true;
      return;
    }
    if (!chart) return;
    const found = pick(matchChart(chart.entries, items, tmdbIds)).slice(0, ROW_LENGTH);
    if (found.length >= MIN_ROW) rows.push({ id, title, note: chart.source, items: found });
  };
  const byRating = (a: ItemView, b: ItemView) => (b.rating ?? -1) - (a.rating ?? -1) || (b.year ?? 0) - (a.year ?? 0);

  const watching = continueWatching(db, viewer, 60).filter(item => inLibrary.has(item.showId ?? item.id)).slice(0, ROW_LENGTH);
  if (watching.length) rows.push({ id: 'continue', title: 'Continue watching', wide: true, items: watching });

  const forYou = recommend(items, allTitles(db, viewer), viewingHistory(db, viewer), now);
  if (forYou) rows.push({ id: 'forYou', title: 'Recommended for you', note: forYou.note, items: forYou.items });

  chartRow('trending', 'trending', 'Trending this week');

  const newest = [...items].filter(item => item.year).sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || b.addedAt - a.addedAt).slice(0, ROW_LENGTH);
  if (newest.length >= MIN_ROW) rows.push({ id: 'new', title: 'New releases', items: newest });

  chartRow('popular', 'popular', 'Popular right now');

  const season = seasonal(items, new Date(now));
  if (season) rows.push({ id: 'seasonal', title: season.title, note: season.note, items: season.items });

  const before = rows.length;
  chartRow('mustWatch', 'topRated', 'Must watch', found => found.filter(unwatched));
  if (rows.length === before) {
    // Without a chart (no TMDB key), the library's own ratings stand in.
    const best = items.filter(item => unwatched(item) && (item.rating ?? 0) >= 7.5).sort(byRating).slice(0, ROW_LENGTH);
    if (best.length >= MIN_ROW) rows.push({ id: 'mustWatch', title: 'Must watch', note: 'Highest rated you haven’t seen', items: best });
  }

  if (kind === 'show') {
    // A show is new again whenever an episode arrives.
    const latest = new Map(
      (db.prepare("SELECT parent_id AS id, MAX(added_at) AS at FROM items WHERE library_id = ? AND kind = 'episode' GROUP BY parent_id").all(libraryId) as { id: number; at: number }[])
        .map(row => [row.id, row.at]),
    );
    const updated = [...items].sort((a, b) => (latest.get(b.id) ?? b.addedAt) - (latest.get(a.id) ?? a.addedAt)).slice(0, ROW_LENGTH);
    if (updated.length >= MIN_ROW) rows.push({ id: 'recent', title: 'New episodes', items: updated });
  } else {
    const recent = [...items].sort((a, b) => b.addedAt - a.addedAt).slice(0, ROW_LENGTH);
    if (recent.length >= MIN_ROW) rows.push({ id: 'recent', title: 'Recently added', items: recent });
  }

  const day = Math.floor(now / 86_400_000);
  const pick = dailyShuffle(items.filter(unwatched), day * 7919 + libraryId).slice(0, ROW_LENGTH);
  if (pick.length >= MIN_ROW) rows.push({ id: 'pick', title: 'Something you haven’t seen', note: 'New picks every day', items: pick });

  // The library's most common genres, best rated first.
  const counts = new Map<string, number>();
  for (const item of items) for (const genre of item.genres) counts.set(genre, (counts.get(genre) ?? 0) + 1);
  const genres = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name]) => name);
  for (const genre of dailyShuffle(genres, day + libraryId).slice(0, 6)) {
    const list = items.filter(item => item.genres.includes(genre)).sort(byRating).slice(0, ROW_LENGTH);
    if (list.length >= MIN_ROW) rows.push({ id: `genre:${genre}`, title: genre, genre, items: list });
  }

  return { rows, chartsPending };
}
