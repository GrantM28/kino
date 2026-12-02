/**
 * Fills in descriptions and artwork for scanned items.
 *
 * Local artwork wins: a `poster.jpg`/`folder.jpg`/`cover.jpg` (and
 * `fanart.jpg`/`backdrop.jpg`) beside a movie or in a show folder is copied in.
 * Otherwise, with a TMDB key configured, the title and year are looked up on
 * TMDB and its poster, backdrop and episode stills are downloaded, so the
 * browser only ever loads images from this server.
 *
 * An item is marked checked once a lookup completes (found or not); a network
 * failure leaves it unchecked so the next scan retries it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import { sortTitle } from './parse.ts';

const API = 'https://api.themoviedb.org/3';
const IMAGES = 'https://image.tmdb.org/t/p';
const POSTER_NAMES = ['poster', 'folder', 'cover'];
const BACKDROP_NAMES = ['fanart', 'backdrop', 'background'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

interface PendingItem {
  id: number;
  library_id: number;
  kind: 'movie' | 'show';
  title: string;
  year: number | null;
  folder: string | null;
  library_path: string;
  tmdb_id: number | null;
  match_locked: number;
}

interface TmdbDetails {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  tagline?: string;
  vote_average?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  genres?: { name: string }[];
  credits?: { cast?: { name: string; character?: string }[] };
  aggregate_credits?: { cast?: { name: string; roles?: { character?: string }[] }[] };
  release_dates?: { results?: { iso_3166_1: string; release_dates?: { certification?: string }[] }[] };
  content_ratings?: { results?: { iso_3166_1: string; rating?: string }[] };
}

export interface MatchCandidate {
  tmdbId: number;
  title: string;
  year: number | null;
  overview: string;
}

const PENDING_COLUMNS = 'i.id, i.library_id, i.kind, i.title, i.year, i.folder, l.path AS library_path, i.tmdb_id, i.match_locked';

interface TmdbResult {
  id: number;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  first_air_date?: string;
}

interface TmdbEpisode {
  episode_number: number;
  name?: string;
  overview?: string;
  still_path?: string | null;
}

class NetworkError extends Error {}

export class MetadataService {
  private db: Db;
  private key: string | null;
  private imageDir: string;

  constructor(db: Db, dataDir: string, key: string | null) {
    this.db = db;
    this.key = key;
    this.imageDir = path.join(dataDir, 'images');
  }

  get imagesPath(): string {
    return this.imageDir;
  }

  /** Looks up every movie and show not checked yet. */
  async refreshPending(libraryId?: number): Promise<void> {
    await fs.mkdir(this.imageDir, { recursive: true });
    const rows = this.db
      .prepare(
        `SELECT ${PENDING_COLUMNS}
         FROM items i JOIN libraries l ON l.id = i.library_id
         WHERE i.kind IN ('movie', 'show') AND i.metadata_checked_at IS NULL ${libraryId ? 'AND i.library_id = ?' : ''}`,
      )
      .all(...(libraryId ? [libraryId] : [])) as unknown as PendingItem[];
    for (const item of rows) {
      try {
        await this.refreshItem(item);
        this.db.prepare('UPDATE items SET metadata_checked_at = ? WHERE id = ?').run(Date.now(), item.id);
      } catch (error) {
        if (!(error instanceof NetworkError)) {
          console.warn(`[metadata] ${item.title}: ${(error as Error).message}`);
          this.db.prepare('UPDATE items SET metadata_checked_at = ? WHERE id = ?').run(Date.now(), item.id);
        }
      }
    }
  }

  private async refreshItem(item: PendingItem): Promise<void> {
    // A movie loose in the library root has no folder of its own to hold artwork.
    const ownFolder = item.folder && path.resolve(item.folder) !== path.resolve(item.library_path) ? item.folder : null;
    const localPoster = ownFolder ? await findImage(ownFolder, POSTER_NAMES) : null;
    const localBackdrop = ownFolder ? await findImage(ownFolder, BACKDROP_NAMES) : null;
    if (localPoster) this.setImage(item.id, 'poster', await this.copyLocal(localPoster, `${item.id}-poster`));
    if (localBackdrop) this.setImage(item.id, 'backdrop', await this.copyLocal(localBackdrop, `${item.id}-backdrop`));
    if (!this.key) return;

    // A match an admin chose is kept; otherwise search by title and year.
    const tmdbId = item.match_locked && item.tmdb_id ? item.tmdb_id : (await this.search(item.kind, item.title, item.year))?.id;
    if (!tmdbId) return;
    const details = (await this.request(
      item.kind === 'movie' ? `/movie/${tmdbId}?append_to_response=credits,release_dates` : `/tv/${tmdbId}?append_to_response=aggregate_credits,content_ratings`,
    )) as TmdbDetails | null;
    if (!details) return;
    const title = (details.title ?? details.name)?.trim();
    const credits = details.credits?.cast ?? details.aggregate_credits?.cast?.map(member => ({ name: member.name, character: member.roles?.[0]?.character })) ?? [];
    const cast = credits.slice(0, 12).map(member => ({ name: String(member.name).slice(0, 80), character: member.character ? String(member.character).slice(0, 80) : null }));
    const rating = Number(details.vote_average);
    this.db.prepare(
      `UPDATE items SET tmdb_id = ?, title = COALESCE(?, title), sort_title = COALESCE(?, sort_title), overview = ?, year = COALESCE(?, year),
       genres = ?, rating = ?, content_rating = ?, tagline = ?, cast_members = ? WHERE id = ?`,
    ).run(
      tmdbId,
      title || null,
      title ? sortTitle(title) : null,
      details.overview?.trim() || null,
      yearOf(details.release_date ?? details.first_air_date),
      JSON.stringify((details.genres ?? []).map(genre => String(genre.name)).slice(0, 8)),
      Number.isFinite(rating) && rating > 0 ? Math.round(rating * 10) / 10 : null,
      certification(details),
      details.tagline?.trim() || null,
      JSON.stringify(cast),
      item.id,
    );
    if (!localPoster && safeImagePath(details.poster_path)) this.setImage(item.id, 'poster', await this.download(`${IMAGES}/w500${details.poster_path}`, `${item.id}-poster`));
    if (!localBackdrop && safeImagePath(details.backdrop_path)) this.setImage(item.id, 'backdrop', await this.download(`${IMAGES}/w1280${details.backdrop_path}`, `${item.id}-backdrop`));
    if (item.kind === 'show') await this.refreshEpisodes(item.id, tmdbId);
  }

  private async refreshEpisodes(showId: number, tmdbId: number): Promise<void> {
    const seasons = this.db.prepare("SELECT DISTINCT season FROM items WHERE parent_id = ? AND kind = 'episode'").all(showId) as { season: number }[];
    for (const { season } of seasons) {
      const data = (await this.request(`/tv/${tmdbId}/season/${season}`)) as { episodes?: TmdbEpisode[] } | null;
      for (const episode of data?.episodes ?? []) {
        const rows = this.db.prepare("SELECT id, title FROM items WHERE parent_id = ? AND kind = 'episode' AND season = ? AND episode = ?").all(showId, season, episode.episode_number) as { id: number; title: string }[];
        for (const row of rows) {
          const placeholder = /^Episode \d+$/.test(row.title);
          this.db.prepare('UPDATE items SET title = ?, overview = ? WHERE id = ?').run(placeholder && episode.name ? episode.name : row.title, episode.overview || null, row.id);
          if (safeImagePath(episode.still_path)) this.setImage(row.id, 'poster', await this.download(`${IMAGES}/w300${episode.still_path}`, `${row.id}-still`));
        }
      }
    }
  }

  /** TMDB results for a title, for an admin choosing the right match by hand. */
  async candidates(kind: 'movie' | 'show', query: string, year: number | null): Promise<MatchCandidate[]> {
    if (!this.key) throw new Error('Set TMDB_API_KEY to look titles up on TMDB.');
    const type = kind === 'movie' ? 'movie' : 'tv';
    const params = new URLSearchParams({ query, include_adult: 'false' });
    if (year) params.set(kind === 'movie' ? 'year' : 'first_air_date_year', String(year));
    const data = (await this.request(`/search/${type}?${params}`)) as { results?: (TmdbResult & { title?: string; name?: string })[] } | null;
    return (data?.results ?? []).slice(0, 12).map(result => ({
      tmdbId: result.id,
      title: String(result.title ?? result.name ?? ''),
      year: yearOf(result.release_date ?? result.first_air_date),
      overview: String(result.overview ?? '').slice(0, 300),
    }));
  }

  /** Pins an item to a TMDB id and looks it up again at once. */
  async setMatch(itemId: number, tmdbId: number): Promise<void> {
    if (!this.key) throw new Error('Set TMDB_API_KEY to look titles up on TMDB.');
    this.db.prepare("UPDATE items SET tmdb_id = ?, match_locked = 1, metadata_checked_at = NULL WHERE id = ? AND kind IN ('movie', 'show')").run(tmdbId, itemId);
    const row = this.db.prepare(`SELECT ${PENDING_COLUMNS} FROM items i JOIN libraries l ON l.id = i.library_id WHERE i.id = ?`).get(itemId) as PendingItem | undefined;
    if (!row) return;
    await fs.mkdir(this.imageDir, { recursive: true });
    await this.refreshItem(row);
    this.db.prepare('UPDATE items SET metadata_checked_at = ? WHERE id = ?').run(Date.now(), itemId);
  }

  private async search(kind: 'movie' | 'show', title: string, year: number | null): Promise<TmdbResult | null> {
    const type = kind === 'movie' ? 'movie' : 'tv';
    const yearParam = kind === 'movie' ? 'year' : 'first_air_date_year';
    const query = new URLSearchParams({ query: title, include_adult: 'false' });
    if (year) query.set(yearParam, String(year));
    let data = (await this.request(`/search/${type}?${query}`)) as { results?: TmdbResult[] } | null;
    if (!data?.results?.length && year) {
      query.delete(yearParam);
      data = (await this.request(`/search/${type}?${query}`)) as { results?: TmdbResult[] } | null;
    }
    return data?.results?.[0] ?? null;
  }

  private async request(pathAndQuery: string): Promise<unknown> {
    const url = new URL(API + pathAndQuery);
    const headers: Record<string, string> = { Accept: 'application/json' };
    // A v4 read access token is a JWT; a v3 key is a short hex string.
    if (this.key!.startsWith('eyJ')) headers.Authorization = `Bearer ${this.key}`;
    else url.searchParams.set('api_key', this.key!);
    let response: Response;
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new NetworkError('TMDB unreachable');
    }
    if (response.status === 404) return null;
    if (response.status === 429 || response.status >= 500) throw new NetworkError(`TMDB HTTP ${response.status}`);
    if (response.status === 401) throw new Error('TMDB rejected the API key. Check TMDB_API_KEY.');
    if (!response.ok) throw new Error(`TMDB HTTP ${response.status}`);
    return response.json();
  }

  private async download(url: string, baseName: string): Promise<string> {
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new NetworkError('Image download failed');
    }
    if (!response.ok) throw new NetworkError(`Image HTTP ${response.status}`);
    const name = `${baseName}${path.extname(new URL(url).pathname) || '.jpg'}`;
    await fs.writeFile(path.join(this.imageDir, name), Buffer.from(await response.arrayBuffer()));
    return name;
  }

  private async copyLocal(file: string, baseName: string): Promise<string> {
    const name = `${baseName}${path.extname(file).toLowerCase()}`;
    await fs.copyFile(file, path.join(this.imageDir, name));
    return name;
  }

  private setImage(id: number, column: 'poster' | 'backdrop', name: string): void {
    this.db.prepare(`UPDATE items SET ${column} = ? WHERE id = ?`).run(name, id);
  }
}

async function findImage(folder: string, names: string[]): Promise<string | null> {
  let entries: string[];
  try {
    entries = await fs.readdir(folder);
  } catch {
    return null;
  }
  const byLower = new Map(entries.map(entry => [entry.toLowerCase(), entry]));
  for (const name of names) {
    for (const extension of IMAGE_EXTENSIONS) {
      const match = byLower.get(name + extension);
      if (match) return path.join(folder, match);
    }
  }
  return null;
}

/** TMDB image paths look like `/abc123.jpg`; anything else is ignored rather than put into a URL. */
function safeImagePath(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\/[\w-]{1,100}\.(jpg|jpeg|png|webp)$/i.test(value);
}

/** The US age rating (PG-13, TV-MA), falling back to the first rating listed. */
function certification(details: TmdbDetails): string | null {
  const movie = details.release_dates?.results ?? [];
  const movieRating = (movie.find(entry => entry.iso_3166_1 === 'US') ?? movie[0])?.release_dates?.find(date => date.certification)?.certification;
  const tv = details.content_ratings?.results ?? [];
  const tvRating = (tv.find(entry => entry.iso_3166_1 === 'US') ?? tv[0])?.rating;
  const value = (movieRating || tvRating || '').trim();
  return value && value.length <= 12 ? value : null;
}

function yearOf(date: string | undefined): number | null {
  const year = Number(date?.slice(0, 4));
  return Number.isInteger(year) && year > 1800 ? year : null;
}
