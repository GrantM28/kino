/**
 * Fills in descriptions, genres, ratings, cast and artwork for scanned items.
 *
 * Sources, tried in order until one finds the title:
 * - TMDB, when `TMDB_API_KEY` is set (movies and shows);
 * - TVmaze for shows and Wikidata/Wikipedia for movies, which need no key,
 *   so a fresh install gets metadata with no setup.
 * Local artwork still wins: a `poster.jpg`/`folder.jpg`/`cover.jpg` (and
 * `fanart.jpg`/`backdrop.jpg`) beside a movie or in a show folder is used
 * instead of downloaded artwork. An NFO file beside the media (see nfo.ts)
 * matches a title exactly by the ids it lists, and its own fields win over
 * any source's; with no source match, the NFO alone describes the title. An
 * admin's manual match pins a title to one source and id across rescans.
 *
 * Artwork is downloaded and served from this server, so browsers never
 * contact a third party. Downloads are accepted only over HTTPS from an
 * allow-list of image hosts (redirects included), only with an image
 * content type, and only up to {@link MAX_IMAGE_BYTES}.
 *
 * An item is marked checked once a lookup completes (found or not); a network
 * failure leaves it unchecked so the next scan retries it.
 */
import { applyEdits, ARTWORK_TYPES, EditError, FIELD_NAMES, type ImageType, readEdits, saveEdits } from './edits.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import { bestFrame } from './frames.ts';
import { outputExtension, reencodeImage } from './images.ts';
import { type NfoData, readNfo } from './nfo.ts';
import { parseEpisode, parseTitle, placeAbsolute, sortTitle } from './parse.ts';
import { tmdbProvider } from './providers/tmdb.ts';
import { tvmazeProvider } from './providers/tvmaze.ts';
import { bestCandidate, type Candidate, type ChartEntry, type ChartName, type Details, type ExternalIds, type ImageOption, type Kind, NetworkError, normalizeGenres, politeFetch, type Provider, type SourceName } from './providers/types.ts';
import { findPerson, wikidataPerson, wikidataProvider } from './providers/wikidata.ts';
import type { CastMember, PersonDetails } from './providers/types.ts';
import { rankCandidates, type RankedCandidate } from './matching.ts';

const POSTER_NAMES = ['poster', 'folder', 'cover'];
const BACKDROP_NAMES = ['fanart', 'backdrop', 'background'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
export const IMAGE_HOSTS = new Set(['image.tmdb.org', 'static.tvmaze.com', 'upload.wikimedia.org', 'thumb.wikimedia.org', 'commons.wikimedia.org']);
const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** The file extension for a JPEG, PNG or WebP image, read from its leading bytes; null for anything else. */
export function imageExtension(bytes: Uint8Array): '.jpg' | '.png' | '.webp' | null {
  const starts = (signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
  if (starts([0xff, 0xd8, 0xff])) return '.jpg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return '.png';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return '.webp';
  return null;
}
const PERSON_TTL_MS = 30 * 86_400_000;

interface PendingItem {
  id: number;
  library_id: number;
  kind: Kind;
  title: string;
  year: number | null;
  folder: string | null;
  path: string | null;
  library_path: string;
  metadata_source: string | null;
  metadata_id: string | null;
  match_locked: number;
}

const PENDING_COLUMNS = 'i.id, i.library_id, i.kind, i.title, i.year, i.folder, i.path, l.path AS library_path, i.metadata_source, i.metadata_id, i.match_locked';

/**
 * The title and year to search for, read again from the folder or file name
 * (as the scanner does) rather than from the item, whose title an earlier
 * match may have replaced.
 */
export function fileTitle(item: Pick<PendingItem, 'kind' | 'folder' | 'path' | 'library_path' | 'title' | 'year'>): { title: string; year: number | null } {
  const ownFolder = item.folder && path.resolve(item.folder) !== path.resolve(item.library_path) ? item.folder : null;
  if (item.kind === 'show') return ownFolder ? parseTitle(path.basename(ownFolder)) : { title: item.title, year: item.year };
  const fromFile = item.path ? parseTitle(path.parse(item.path).name) : null;
  const fromFolder = ownFolder ? parseTitle(path.basename(ownFolder)) : null;
  if (fromFolder?.title) return { title: fromFolder.title, year: fromFolder.year ?? fromFile?.year ?? null };
  return fromFile ?? { title: item.title, year: item.year };
}

export type MatchCandidate = Candidate & { sourceLabel: string };
export type { RankedCandidate } from './matching.ts';

export class MetadataService {
  private db: Db;
  private imageDir: string;
  private providers: Provider[];
  /** ffmpeg, when artwork may be taken from the video itself; null turns that off. */
  private frameFfmpeg: string | null;
  /** ffmpeg, which re-encodes every downloaded image before it is stored. */
  private imageFfmpeg: string;

  constructor(db: Db, dataDir: string, tmdbKey: string | null, sources: string[], imageFfmpeg: string, frameFfmpeg: string | null = null) {
    this.db = db;
    this.imageFfmpeg = imageFfmpeg;
    this.frameFfmpeg = frameFfmpeg;
    this.imageDir = path.join(dataDir, 'images');
    this.providers = [];
    this.configure(tmdbKey, sources);
  }

  /** Uses these sources, in this order, from the next lookup on; TMDB only with a key. */
  configure(tmdbKey: string | null, sources: string[]): void {
    const available: Record<string, () => Provider | null> = {
      tmdb: () => (tmdbKey ? tmdbProvider(tmdbKey) : null),
      tvmaze: tvmazeProvider,
      wikidata: wikidataProvider,
    };
    this.providers = sources.map(source => available[source]?.() ?? null).filter((provider): provider is Provider => !!provider);
  }

  /** Turns taking artwork from the video itself on (with this ffmpeg) or off (null). */
  setFrameFfmpeg(ffmpeg: string | null): void {
    this.frameFfmpeg = ffmpeg;
  }

  /** Rewrites stored genre names to the shared vocabulary; cheap, idempotent, run at startup. */
  normalizeStoredGenres(): number {
    let changed = 0;
    for (const row of this.db.prepare('SELECT id, genres FROM items WHERE genres IS NOT NULL').all() as { id: number; genres: string }[]) {
      let stored: unknown;
      try {
        stored = JSON.parse(row.genres);
      } catch {
        continue;
      }
      if (!Array.isArray(stored)) continue;
      const normalized = JSON.stringify(normalizeGenres(stored.filter((genre): genre is string => typeof genre === 'string')));
      if (normalized !== row.genres) {
        this.db.prepare('UPDATE items SET genres = ? WHERE id = ?').run(normalized, row.id);
        changed++;
      }
    }
    return changed;
  }

  get imagesPath(): string {
    return this.imageDir;
  }

  /** A ranked list from the first source that publishes one (TMDB), or null when none does. */
  async chart(kind: Kind, chart: ChartName, pages: number): Promise<{ source: string; entries: ChartEntry[] } | null> {
    const provider = this.providers.find(candidate => candidate.chart && candidate.kinds.includes(kind));
    if (!provider?.chart) return null;
    return { source: provider.label, entries: await provider.chart(kind, chart, pages) };
  }

  /** The sources in use, in the order they are tried, for display. */
  sources(): { name: SourceName; label: string; kinds: Kind[] }[] {
    return this.providers.map(({ name, label, kinds }) => ({ name, label, kinds }));
  }

  /** Looks up every movie and show not checked yet; returns how many were put off by a source being unreachable or busy. */
  /**
   * Looks up every title not yet checked. Returns how many a busy or
   * unreachable source turned away, and whether it stopped early because
   * `stopEarly` said something more urgent (a scan) is waiting.
   */
  async refreshPending(
    libraryId?: number,
    stopEarly: () => boolean = () => false,
    onProgress: (done: number, total: number, current: string | null) => void = () => {},
  ): Promise<{ deferred: number; stopped: boolean }> {
    await fs.mkdir(this.imageDir, { recursive: true });
    const rows = this.db
      .prepare(
        `SELECT ${PENDING_COLUMNS}
         FROM items i JOIN libraries l ON l.id = i.library_id
         WHERE i.kind IN ('movie', 'show') AND i.metadata_checked_at IS NULL ${libraryId ? 'AND i.library_id = ?' : ''}`,
      )
      .all(...(libraryId ? [libraryId] : [])) as unknown as PendingItem[];
    let deferred = 0;
    let handled = 0;
    for (const item of rows) {
      if (stopEarly()) return { deferred, stopped: true };
      onProgress(handled++, rows.length, item.title);
      try {
        await this.refreshItem(item);
        applyEdits(this.db, item.id);
        this.markChecked(item.id);
      } catch (error) {
        if (error instanceof NetworkError) {
          // Left unchecked, so it is tried again shortly.
          console.warn(`[metadata] ${item.title}: ${error.message}; will try again`);
          deferred++;
        } else {
          console.warn(`[metadata] ${item.title}: ${(error as Error).message}`);
          this.markChecked(item.id);
        }
      }
    }
    return { deferred, stopped: false };
  }

  private markChecked(id: number): void {
    this.db.prepare('UPDATE items SET metadata_checked_at = ? WHERE id = ?').run(Date.now(), id);
  }

  private async refreshItem(item: PendingItem): Promise<void> {
    // A movie loose in the library root has no folder of its own to hold artwork.
    const ownFolder = item.folder && path.resolve(item.folder) !== path.resolve(item.library_path) ? item.folder : null;
    const localPoster = ownFolder ? await findImage(ownFolder, POSTER_NAMES) : null;
    const localBackdrop = ownFolder ? await findImage(ownFolder, BACKDROP_NAMES) : null;
    if (localPoster) this.setImage(item.id, 'poster', await this.copyLocal(localPoster, `${item.id}-poster`));
    if (localBackdrop) this.setImage(item.id, 'backdrop', await this.copyLocal(localBackdrop, `${item.id}-backdrop`));
    const nfo = await readNfo(item.kind, item.path, ownFolder);

    // A YouTube channel's downloads, numbered by year, aren't on TMDB; any match by name would be a different show.
    const channel = item.kind === 'show' && !item.match_locked && !nfo && this.isDatedShow(item.id);
    const found = channel ? null : await this.find(item, nfo?.ids);
    if (!found) {
      // An earlier automatic match that no longer holds is undone, not kept.
      if (item.metadata_source && !item.match_locked) this.clear(item, !!localPoster, !!localBackdrop);
      if (nfo) {
        this.applyNfo(item.id, nfo);
        if (nfo.cast.length) await this.linkCast(item.id, 'nfo', nfo.cast);
      }
      if (item.kind === 'show') await this.applyEpisodeNfos(item.id);
      if (item.kind === 'show') await this.thumbnailsBesideVideos(item.id);
      await this.artworkFromVideo(item);
      return;
    }
    const { provider, details } = found;
    this.store(item.id, details);
    if (nfo) this.applyNfo(item.id, nfo);
    // The source's cast has people pages; the NFO's is used only when the source lists none.
    if (details.cast.length || !nfo?.cast.length) await this.linkCast(item.id, details.source, details.cast);
    else await this.linkCast(item.id, 'nfo', nfo.cast);
    if (!localPoster && details.posterUrl) await this.saveImage(item.id, 'poster', details.posterUrl, `${item.id}-poster`);
    if (!localBackdrop && details.backdropUrl) await this.saveImage(item.id, 'backdrop', details.backdropUrl, `${item.id}-backdrop`);
    if (item.kind === 'show' && provider.episodes) await this.refreshEpisodes(item.id, provider, details.id);
    if (item.kind === 'show') await this.applyEpisodeNfos(item.id);
    if (item.kind === 'show') await this.thumbnailsBesideVideos(item.id);
    await this.artworkFromVideo(item);
  }

  /** Whether every episode of a show is numbered by year, as a YouTube channel's downloads are. */
  private isDatedShow(showId: number): boolean {
    const row = this.db.prepare("SELECT COUNT(*) AS episodes, SUM(season >= 1900) AS dated FROM items WHERE parent_id = ? AND kind = 'episode'").get(showId) as { episodes: number; dated: number | null };
    return row.episodes > 0 && row.dated === row.episodes;
  }

  /**
   * Pictures saved beside episodes (yt-dlp's `--write-thumbnail` writes
   * `Video [id].webp` next to `Video [id].mp4`): each becomes its episode's
   * still, and a show with no poster takes its first episode's as poster and
   * backdrop.
   */
  private async thumbnailsBesideVideos(showId: number): Promise<void> {
    const episodes = this.db.prepare("SELECT id, path, poster FROM items WHERE parent_id = ? AND kind = 'episode' AND path IS NOT NULL ORDER BY season, episode").all(showId) as { id: number; path: string; poster: string | null }[];
    const listings = new Map<string, Map<string, string>>();
    let first: string | null = null;
    for (const episode of episodes) {
      const dir = path.dirname(episode.path);
      if (!listings.has(dir)) {
        const names = await fs.readdir(dir).catch(() => [] as string[]);
        listings.set(dir, new Map(names.map(name => [name.toLowerCase(), name])));
      }
      const stem = path.parse(episode.path).name.toLowerCase();
      const extension = IMAGE_EXTENSIONS.find(candidate => listings.get(dir)!.has(stem + candidate));
      if (!extension) continue;
      const file = path.join(dir, listings.get(dir)!.get(stem + extension)!);
      first ??= file;
      if (!episode.poster) this.setImage(episode.id, 'poster', await this.copyLocal(file, `${episode.id}-thumb`));
    }
    if (!first) return;
    const show = this.db.prepare('SELECT poster, backdrop FROM items WHERE id = ?').get(showId) as { poster: string | null; backdrop: string | null };
    if (!show.poster) this.setImage(showId, 'poster', await this.copyLocal(first, `${showId}-poster`));
    if (!show.backdrop) this.setImage(showId, 'backdrop', await this.copyLocal(first, `${showId}-backdrop`));
  }

  /**
   * Writes what an NFO says over what is stored: the library owner's own
   * title, description, year, ratings and genres win over any source's.
   */
  private applyNfo(itemId: number, nfo: NfoData): void {
    this.db.prepare(
      `UPDATE items SET title = COALESCE(?, title), sort_title = COALESCE(?, sort_title), overview = COALESCE(?, overview), tagline = COALESCE(?, tagline), trailer = COALESCE(?, trailer),
       year = COALESCE(?, year), content_rating = COALESCE(?, content_rating), rating = COALESCE(?, rating), genres = COALESCE(?, genres) WHERE id = ?`,
    ).run(
      nfo.title,
      nfo.title ? sortTitle(nfo.title) : null,
      nfo.plot,
      nfo.tagline,
      nfo.trailer,
      nfo.year,
      nfo.contentRating,
      nfo.rating,
      nfo.genres.length ? JSON.stringify(normalizeGenres(nfo.genres)) : null,
      itemId,
    );
  }

  /** Episode titles and descriptions from `<episode file>.nfo` files, over whatever the source said. */
  private async applyEpisodeNfos(showId: number): Promise<void> {
    const episodes = this.db.prepare("SELECT id, path FROM items WHERE parent_id = ? AND kind = 'episode' AND path IS NOT NULL").all(showId) as { id: number; path: string }[];
    for (const episode of episodes) {
      const nfo = await readNfo('episode', episode.path, null);
      if (nfo && (nfo.kind === 'episode' || nfo.kind === null)) {
        this.db.prepare('UPDATE items SET title = COALESCE(?, title), overview = COALESCE(?, overview) WHERE id = ?').run(nfo.title, nfo.plot, episode.id);
      }
    }
  }

  /**
   * The details for an item: from its pinned match, then from the first source
   * that knows the ids its NFO lists, then from the first whose search by name
   * finds it.
   */
  private async find(item: PendingItem, ids: ExternalIds = {}): Promise<{ provider: Provider; details: Details } | null> {
    if (item.match_locked && item.metadata_source && item.metadata_id) {
      const provider = this.providers.find(candidate => candidate.name === item.metadata_source);
      if (!provider) return null;
      const details = await provider.details(item.kind, item.metadata_id);
      return details ? { provider, details } : null;
    }
    let transient: unknown = null;
    if (Object.keys(ids).length) {
      for (const provider of this.providers.filter(candidate => candidate.kinds.includes(item.kind) && candidate.lookup)) {
        try {
          const id = await provider.lookup!(item.kind, ids);
          const details = id ? await provider.details(item.kind, id) : null;
          if (details) return { provider, details };
        } catch (error) {
          if (error instanceof NetworkError) transient = error;
          else console.warn(`[metadata] ${provider.label}, ${item.title}: ${(error as Error).message}`);
        }
      }
    }
    const { title, year } = fileTitle(item);
    for (const provider of this.providers.filter(candidate => candidate.kinds.includes(item.kind))) {
      try {
        const match = bestCandidate(await provider.search(item.kind, title, year), title, year);
        if (!match) continue;
        const details = await provider.details(item.kind, match.id);
        if (details) return { provider, details };
      } catch (error) {
        // One source being down should not stop the next from answering.
        if (error instanceof NetworkError) transient = error;
        else console.warn(`[metadata] ${provider.label}, ${item.title}: ${(error as Error).message}`);
      }
    }
    if (transient) throw transient;
    return null;
  }

  /**
   * Fills gaps the sources left with frames from the files: a backdrop for a
   * movie (from the film) or a show (from its first episode), and a still for
   * each episode without one. Sampling points avoid openings and credits.
   */
  private async artworkFromVideo(item: PendingItem): Promise<void> {
    if (!this.frameFfmpeg) return;
    const current = this.db.prepare('SELECT backdrop FROM items WHERE id = ?').get(item.id) as { backdrop: string | null } | undefined;
    if (!current?.backdrop) {
      const source = this.db.prepare(
        item.kind === 'movie'
          ? 'SELECT path, duration FROM items WHERE id = ?'
          : "SELECT path, duration FROM items WHERE parent_id = ? AND kind = 'episode' ORDER BY season, episode LIMIT 1",
      ).get(item.id) as { path: string | null; duration: number | null } | undefined;
      if (source?.path && source.duration) {
        const name = `${item.id}-backdrop-frame.jpg`;
        if (await bestFrame(this.frameFfmpeg, source.path, source.duration, path.join(this.imageDir, name), 1280, [0.22, 0.38, 0.52, 0.67])) this.setImage(item.id, 'backdrop', await this.fingerprint(name));
      }
    }
    if (item.kind !== 'show') return;
    const episodes = this.db.prepare("SELECT id, path, duration FROM items WHERE parent_id = ? AND kind = 'episode' AND poster IS NULL AND path IS NOT NULL AND duration IS NOT NULL").all(item.id) as { id: number; path: string; duration: number }[];
    for (const episode of episodes) {
      const name = `${episode.id}-still-frame.jpg`;
      if (await bestFrame(this.frameFfmpeg, episode.path, episode.duration, path.join(this.imageDir, name), 480, [0.3, 0.5])) this.setImage(episode.id, 'poster', await this.fingerprint(name));
    }
  }

  private clear(item: PendingItem, keepPoster: boolean, keepBackdrop: boolean): void {
    const { title, year } = fileTitle(item);
    this.db.prepare(
      `UPDATE items SET metadata_source = NULL, metadata_id = NULL, tmdb_id = NULL, title = ?, sort_title = ?, year = ?, overview = NULL, genres = NULL,
       rating = NULL, content_rating = NULL, tagline = NULL, trailer = NULL, cast_members = NULL, collection_id = NULL${keepPoster ? '' : ', poster = NULL'}${keepBackdrop ? '' : ', backdrop = NULL'} WHERE id = ?`,
    ).run(title, sortTitle(title), year, item.id);
  }

  private store(itemId: number, details: Details): void {
    this.db.prepare(
      `UPDATE items SET metadata_source = ?, metadata_id = ?, tmdb_id = ?, title = COALESCE(?, title), sort_title = COALESCE(?, sort_title),
       overview = COALESCE(?, overview), year = COALESCE(?, year), genres = ?, rating = ?, content_rating = ?, tagline = ?, trailer = ?, cast_members = ? WHERE id = ?`,
    ).run(
      details.source,
      details.id,
      details.source === 'tmdb' ? Number(details.id) : null,
      details.title,
      details.title ? sortTitle(details.title) : null,
      details.overview,
      details.year,
      JSON.stringify(normalizeGenres(details.genres)),
      details.rating,
      details.contentRating,
      details.tagline,
      details.trailer,
      JSON.stringify(details.cast),
      itemId,
    );
    this.setCollection(itemId, details);
  }

  /** Files the movie under its film series, and drops collections no title belongs to any more. */
  private setCollection(itemId: number, details: Details): void {
    let collectionId: number | null = null;
    if (details.collection) {
      collectionId = (this.db.prepare(
        `INSERT INTO collections (source, source_id, name) VALUES (?, ?, ?)
         ON CONFLICT (source, source_id) DO UPDATE SET name = excluded.name RETURNING id`,
      ).get(details.source, details.collection.id, details.collection.name) as { id: number }).id;
    }
    this.db.prepare('UPDATE items SET collection_id = ? WHERE id = ?').run(collectionId, itemId);
    this.db.exec('DELETE FROM collections WHERE id NOT IN (SELECT collection_id FROM items WHERE collection_id IS NOT NULL)');
  }

  private async refreshEpisodes(showId: number, provider: Provider, sourceId: string): Promise<void> {
    // Episodes numbered straight through (anime's "145") go to their real season.
    if (provider.seasonSizes && this.db.prepare("SELECT 1 FROM items WHERE parent_id = ? AND kind = 'episode' AND absolute_episode IS NOT NULL LIMIT 1").get(showId)) {
      const sizes = await provider.seasonSizes(sourceId);
      if (Object.keys(sizes).length) {
        this.db.prepare('UPDATE items SET season_sizes = ? WHERE id = ?').run(JSON.stringify(sizes), showId);
        const place = this.db.prepare('UPDATE items SET season = ?, episode = ? WHERE id = ?');
        for (const row of this.db.prepare("SELECT id, absolute_episode FROM items WHERE parent_id = ? AND kind = 'episode' AND absolute_episode IS NOT NULL").all(showId) as { id: number; absolute_episode: number }[]) {
          const { season, episode } = placeAbsolute(row.absolute_episode, sizes);
          place.run(season, episode, row.id);
        }
      }
    }
    const seasons = (this.db.prepare("SELECT DISTINCT season FROM items WHERE parent_id = ? AND kind = 'episode'").all(showId) as { season: number }[]).map(row => row.season);
    for (const episode of await provider.episodes!(sourceId, seasons)) {
      const rows = this.db.prepare("SELECT id, title FROM items WHERE parent_id = ? AND kind = 'episode' AND season = ? AND episode = ?").all(showId, episode.season, episode.episode) as { id: number; title: string }[];
      for (const row of rows) {
        // A title from the file name ("Pilot") is kept; a placeholder ("Episode 3") is replaced.
        const placeholder = /^Episode \d+$/.test(row.title);
        this.db.prepare('UPDATE items SET title = ?, overview = COALESCE(?, overview) WHERE id = ?').run(placeholder && episode.title ? episode.title : row.title, episode.overview, row.id);
        if (episode.stillUrl) await this.saveImage(row.id, 'poster', episode.stillUrl, `${row.id}-still`);
      }
    }
  }

  /** Results from every source that covers the kind, for an admin choosing the right match by hand. */
  /** Every source's results for a search, most likely first, the same title from several sources as one. */
  async candidates(kind: Kind, query: string, year: number | null): Promise<RankedCandidate[]> {
    const providers = this.providers.filter(candidate => candidate.kinds.includes(kind));
    const errors: string[] = [];
    // The sources are asked at once: each one's wait doesn't add to the others'.
    const lists = await Promise.all(providers.map(async provider => {
      try {
        return (await provider.search(kind, query, year)).map(candidate => ({ ...candidate, sourceLabel: provider.label }));
      } catch (error) {
        errors.push(`${provider.label}: ${(error as Error).message}`);
        return [];
      }
    }));
    if (!lists.some(list => list.length) && errors.length) throw new Error(errors.join('; '));
    return rankCandidates(query, year, lists);
  }

  /** Pins an item to one source's entry and looks it up again at once. */
  async setMatch(itemId: number, source: string, id: string): Promise<void> {
    const provider = this.providers.find(candidate => candidate.name === source);
    if (!provider) throw new Error(`${source} isn't an available metadata source.`);
    if (!/^[\w-]{1,20}$/.test(id)) throw new Error('Invalid id.');
    // A new match means earlier corrections were for the wrong title.
    await this.forgetEdits(itemId);
    this.db.prepare("UPDATE items SET metadata_source = ?, metadata_id = ?, match_locked = 1, metadata_checked_at = NULL WHERE id = ? AND kind IN ('movie', 'show')").run(source, id, itemId);
    const row = this.db.prepare(`SELECT ${PENDING_COLUMNS} FROM items i JOIN libraries l ON l.id = i.library_id WHERE i.id = ?`).get(itemId) as PendingItem | undefined;
    if (!row) return;
    await fs.mkdir(this.imageDir, { recursive: true });
    await this.refreshItem(row);
    this.markChecked(itemId);
  }

  /**
   * Downloads artwork into the image folder. A URL off the allow-list, a
   * redirect leaving it, a non-image response, or an oversized one is skipped
   * (the item keeps whatever artwork it had).
   */
  private async saveImage(itemId: number, column: 'poster' | 'backdrop', url: string, baseName: string): Promise<void> {
    const name = await this.download(url, baseName);
    if (name) this.setImage(itemId, column, name);
  }

  /** Downloads an image under the rules above; returns its file name, or null if it was refused. */
  private async download(url: string, baseName: string): Promise<string | null> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' || !IMAGE_HOSTS.has(parsed.hostname)) return null;
    // Paced and retried like metadata requests: Wikimedia limits image downloads too.
    const response = await politeFetch(parsed, { Accept: 'image/*' }, 30_000);
    if (!response) throw new NetworkError(`${parsed.hostname} unreachable (image)`);
    if (response.status === 429 || response.status >= 500) throw new NetworkError(`${parsed.hostname} image HTTP ${response.status}`);
    const finalHost = new URL(response.url || parsed.href).hostname;
    const extension = IMAGE_TYPES[(response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()];
    const declared = Number(response.headers.get('content-length'));
    if (!response.ok || !IMAGE_HOSTS.has(finalHost) || !extension || declared > MAX_IMAGE_BYTES) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES || bytes.length === 0) return null;
    // The bytes must really be an image: a mislabeled or hostile response (HTML,
    // a script, an archive) is never handed on, whatever its Content-Type said.
    const actual = imageExtension(bytes);
    if (!actual) return null;
    // What is stored is ffmpeg's re-encoding of the decoded pixels, never the bytes as downloaded.
    const name = `${baseName}${outputExtension(actual)}`;
    const target = path.join(this.imageDir, name);
    if (!(await reencodeImage(this.imageFfmpeg, actual, bytes, target))) {
      await fs.rm(target, { force: true });
      return null;
    }
    return this.fingerprint(name);
  }

  /**
   * Renames a freshly written image to include a hash of its contents
   * (`12-poster.3f9a0c41b2d7.jpg`) and deletes the versions it replaces. A
   * changed image gets a new URL, so browsers can cache images for good and
   * still show new artwork straight after a fix-match or refresh.
   */
  private async fingerprint(name: string): Promise<string> {
    const extension = path.extname(name);
    const base = name.slice(0, -extension.length);
    const hash = createHash('sha256').update(await fs.readFile(path.join(this.imageDir, name))).digest('hex').slice(0, 12);
    const final = `${base}.${hash}${extension}`;
    await fs.rename(path.join(this.imageDir, name), path.join(this.imageDir, final));
    // Base names are Kino's own (`12-poster`, `person-7`): letters, digits and dashes only.
    const older = /^[\w-]+$/.test(base) ? new RegExp(`^${base}(\\.[0-9a-f]{12})?\\.(jpg|jpeg|png|webp)$`, 'i') : null;
    for (const entry of older ? await fs.readdir(this.imageDir) : []) {
      if (entry !== final && older!.test(entry)) await fs.rm(path.join(this.imageDir, entry), { force: true });
    }
    return final;
  }

  // ---- People -----------------------------------------------------------------

  /**
   * Links a title to its cast, creating people as needed (one per source and
   * id), and downloads a portrait for anyone who has none yet. Cast members a
   * source gave no id for are linked by name under that source.
   */
  private async linkCast(itemId: number, source: SourceName | 'nfo', cast: CastMember[]): Promise<void> {
    this.db.prepare('DELETE FROM item_people WHERE item_id = ?').run(itemId);
    for (const [position, member] of cast.entries()) {
      const sourceId = member.personId ?? `name:${member.name.toLowerCase()}`;
      this.db.prepare('INSERT INTO people (source, source_id, name, photo_url) VALUES (?, ?, ?, ?) ON CONFLICT (source, source_id) DO UPDATE SET name = excluded.name, photo_url = COALESCE(excluded.photo_url, photo_url)').run(
        source, sourceId, member.name, member.photoUrl ?? null,
      );
      const person = this.db.prepare('SELECT id, photo, photo_url FROM people WHERE source = ? AND source_id = ?').get(source, sourceId) as { id: number; photo: string | null; photo_url: string | null };
      this.db.prepare('INSERT OR REPLACE INTO item_people (item_id, person_id, character, position) VALUES (?, ?, ?, ?)').run(itemId, person.id, member.character, position);
      if (!person.photo && person.photo_url) {
        const name = await this.download(person.photo_url, `person-${person.id}`);
        if (name) this.db.prepare('UPDATE people SET photo = ? WHERE id = ?').run(name, person.id);
      }
    }
  }

  /**
   * A person's details, fetched the first time they are asked for and again
   * after {@link PERSON_TTL_MS}. TVmaze has no biographies, so its people are
   * matched to Wikidata (strictly; see `findPerson`) for one. Returns false if
   * no source could be reached (try again later).
   */
  async refreshPerson(personId: number): Promise<boolean> {
    const row = this.db.prepare('SELECT id, source, source_id, name, birth_date, details_checked_at, photo FROM people WHERE id = ?').get(personId) as {
      id: number; source: string; source_id: string; name: string; birth_date: string | null; details_checked_at: number | null; photo: string | null;
    } | undefined;
    if (!row) return false;
    if (row.details_checked_at && Date.now() - row.details_checked_at < PERSON_TTL_MS) return true;
    let details: PersonDetails | null = null;
    try {
      const provider = this.providers.find(candidate => candidate.name === row.source) ?? (row.source === 'wikidata' ? { person: wikidataPerson } : null);
      if (provider?.person && !row.source_id.startsWith('name:')) details = await provider.person(row.source_id);
      if (!details?.bio) {
        const wikidataId = row.source === 'wikidata' && !row.source_id.startsWith('name:') ? row.source_id : await findPerson(details?.name ?? row.name, details?.birthDate ?? row.birth_date);
        const fromWikidata = wikidataId && wikidataId !== row.source_id ? await wikidataPerson(wikidataId) : null;
        if (fromWikidata) {
          details = details
            ? { ...details, bio: fromWikidata.bio, bioSource: fromWikidata.bioSource, birthplace: fromWikidata.birthplace ?? details.birthplace, photoUrl: details.photoUrl ?? fromWikidata.photoUrl, knownFor: details.knownFor.length ? details.knownFor : fromWikidata.knownFor }
            : fromWikidata;
        }
      }
    } catch (error) {
      if (error instanceof NetworkError) return false;
      console.warn(`[metadata] person ${row.name}: ${(error as Error).message}`);
    }
    let photo = row.photo;
    if (details?.photoUrl) photo = (await this.download(details.photoUrl, `person-${row.id}`).catch(() => null)) ?? photo;
    this.db.prepare(
      `UPDATE people SET birth_date = ?, death_date = ?, birthplace = ?, bio = ?, bio_source = ?, known_for = ?, photo = ?, details_checked_at = ? WHERE id = ?`,
    ).run(details?.birthDate ?? row.birth_date, details?.deathDate ?? null, details?.birthplace ?? null, details?.bio ?? null, details?.bioSource ?? null, JSON.stringify(details?.knownFor ?? []), photo, Date.now(), row.id);
    return true;
  }

  private async copyLocal(file: string, baseName: string): Promise<string> {
    const name = `${baseName}${path.extname(file).toLowerCase()}`;
    await fs.copyFile(file, path.join(this.imageDir, name));
    return this.fingerprint(name);
  }

  /** Looks a movie or show (or an episode's show) up again now, then puts any manual edits back. */
  async refreshNow(itemId: number): Promise<void> {
    const parent = this.db.prepare("SELECT parent_id FROM items WHERE id = ? AND kind = 'episode'").get(itemId) as { parent_id: number } | undefined;
    const id = parent?.parent_id ?? itemId;
    const row = this.db.prepare(`SELECT ${PENDING_COLUMNS} FROM items i JOIN libraries l ON l.id = i.library_id WHERE i.id = ?`).get(id) as PendingItem | undefined;
    if (!row) return;
    await fs.mkdir(this.imageDir, { recursive: true });
    try {
      await this.refreshItem(row);
    } finally {
      applyEdits(this.db, id);
    }
    this.markChecked(id);
  }

  /**
   * Forgets the details set by hand (not the artwork): each edited field goes
   * back to what the scan found (the name from the files) or empty, then the
   * title is looked up again to fill them from the sources.
   */
  async revertFields(itemId: number): Promise<void> {
    const edits = readEdits(this.db, itemId);
    const fields = FIELD_NAMES.filter(name => name in edits);
    if (!fields.length) return;
    const row = this.db.prepare(`SELECT ${PENDING_COLUMNS}, i.path AS file FROM items i JOIN libraries l ON l.id = i.library_id WHERE i.id = ?`).get(itemId) as
      (Omit<PendingItem, 'kind'> & { kind: Kind | 'episode'; file: string | null }) | undefined;
    if (!row) return;
    // An episode's name is in its file name (`Show - S01E02 - Title`), if anywhere.
    const scanned = row.kind === 'episode'
      ? { title: (row.file && parseEpisode(path.basename(row.file))?.title) || row.title, year: null }
      : fileTitle({ ...row, kind: row.kind });
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const field of fields) {
      if (field === 'title') sets.push('title = ?', 'sort_title = ?'), values.push(scanned.title, sortTitle(scanned.title));
      else if (field === 'year') sets.push('year = ?'), values.push(scanned.year);
      else sets.push(`${field === 'contentRating' ? 'content_rating' : field} = NULL`);
    }
    saveEdits(this.db, itemId, Object.fromEntries(fields.map(name => [name, undefined])));
    this.db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(...values, itemId);
    await this.refreshNow(itemId);
  }

  /** Drops an item's manual edits, and its episodes', with the images they added. */
  private async forgetEdits(itemId: number): Promise<void> {
    const rows = this.db.prepare('SELECT id FROM items WHERE (id = ? OR parent_id = ?) AND edits IS NOT NULL').all(itemId, itemId) as { id: number }[];
    for (const row of rows) {
      const edits = readEdits(this.db, row.id);
      for (const type of ARTWORK_TYPES) if (edits[type]) await this.removeFile(edits[type]!);
    }
    this.db.prepare('UPDATE items SET edits = NULL WHERE id = ? OR parent_id = ?').run(itemId, itemId);
  }

  private async removeFile(name: string): Promise<void> {
    if (/^[\w.-]+$/.test(name)) await fs.rm(path.join(this.imageDir, name), { force: true });
  }

  /**
   * The artwork the item's sources offer, for an admin to choose from: from
   * the source it was matched with, and from TMDB when its TMDB id is known.
   */
  async imageOptions(itemId: number): Promise<(ImageOption & { source: string })[]> {
    const row = this.db.prepare('SELECT kind, metadata_source, metadata_id, tmdb_id FROM items WHERE id = ?').get(itemId) as
      { kind: string; metadata_source: string | null; metadata_id: string | null; tmdb_id: number | null } | undefined;
    if (!row || (row.kind !== 'movie' && row.kind !== 'show')) return [];
    const found: (ImageOption & { source: string })[] = [];
    for (const provider of this.providers) {
      if (!provider.images || !provider.kinds.includes(row.kind)) continue;
      const id = provider.name === row.metadata_source ? row.metadata_id : provider.name === 'tmdb' && row.tmdb_id ? String(row.tmdb_id) : null;
      if (!id) continue;
      try {
        for (const option of await provider.images(row.kind, id)) found.push({ ...option, source: provider.label });
      } catch (error) {
        console.warn(`[metadata] images from ${provider.label}: ${(error as Error).message}`);
      }
    }
    return found;
  }

  /** Uses a source's image as the item's poster, backdrop or logo; only from the image hosts Kino trusts. */
  async chooseImage(itemId: number, type: ImageType, url: string): Promise<void> {
    await fs.mkdir(this.imageDir, { recursive: true });
    const name = await this.download(url, `${itemId}-${type}-chosen`);
    if (!name) throw new EditError("That image couldn't be downloaded. Try another.");
    await this.keepImage(itemId, type, name);
  }

  /** Uses an uploaded file; it must really be a JPEG, PNG or WebP image. */
  async uploadImage(itemId: number, type: ImageType, bytes: Buffer): Promise<void> {
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new EditError('Images can be up to 15 MB.');
    const extension = imageExtension(bytes);
    if (!extension) throw new EditError('Upload a JPEG, PNG or WebP image.');
    await fs.mkdir(this.imageDir, { recursive: true });
    // Stored as ffmpeg's re-encoding, never the uploaded bytes, like downloaded artwork.
    const name = `${itemId}-${type}-upload${outputExtension(extension)}`;
    const target = path.join(this.imageDir, name);
    if (!(await reencodeImage(this.imageFfmpeg, extension, bytes, target))) {
      await fs.rm(target, { force: true });
      throw new EditError("Kino couldn't read that image. Try another file.");
    }
    await this.keepImage(itemId, type, await this.fingerprint(name));
  }

  /** No image of this type, even after a refresh. */
  async removeImage(itemId: number, type: ImageType): Promise<void> {
    await this.keepImage(itemId, type, null);
  }

  /** Goes back to the artwork lookups find: forgets the choice and looks the item up again. */
  async resetImage(itemId: number, type: ImageType): Promise<void> {
    const old = readEdits(this.db, itemId)[type];
    saveEdits(this.db, itemId, { [type]: undefined });
    if (old) await this.removeFile(old);
    this.db.prepare(`UPDATE items SET ${type} = NULL, metadata_checked_at = NULL WHERE id = ?`).run(itemId);
    const show = this.db.prepare("SELECT parent_id FROM items WHERE id = ? AND kind = 'episode'").get(itemId) as { parent_id: number } | undefined;
    if (show) this.db.prepare('UPDATE items SET metadata_checked_at = NULL WHERE id = ?').run(show.parent_id);
  }

  private async keepImage(itemId: number, type: ImageType, name: string | null): Promise<void> {
    const old = readEdits(this.db, itemId)[type];
    saveEdits(this.db, itemId, { [type]: name });
    if (old && old !== name) await this.removeFile(old);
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
