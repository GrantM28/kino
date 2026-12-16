/**
 * The contract every metadata source fulfils, and the HTTP helper they share.
 *
 * Kino works with no setup: TVmaze (shows) and Wikidata/Wikipedia (movies)
 * need no API key. TMDB is an optional extra used first when a key is set.
 * A provider returns plain normalized data; the metadata service decides
 * what to store and downloads the artwork itself, from an allow-list of
 * image hosts.
 */

export type Kind = 'movie' | 'show';
export type SourceName = 'tmdb' | 'tvmaze' | 'wikidata';

export interface Candidate {
  source: SourceName;
  id: string;
  title: string;
  year: number | null;
  overview: string;
}

export interface Details {
  source: SourceName;
  id: string;
  title: string | null;
  year: number | null;
  overview: string | null;
  tagline: string | null;
  genres: string[];
  rating: number | null;
  contentRating: string | null;
  cast: CastMember[];
  posterUrl: string | null;
  backdropUrl: string | null;
  /** The film series this movie belongs to at the source, such as The Matrix films. */
  collection: CollectionRef | null;
  /** A trailer's YouTube video id, already checked for shape. */
  trailer: string | null;
}

export interface CollectionRef {
  id: string;
  name: string;
}

/** "The Matrix Collection" or "The Matrix film series" → "The Matrix", so names look alike whichever source supplied them. */
export function collectionName(label: string): string | null {
  const name = label.replace(/\s*\((film series|film franchise|franchise|series)\)$/i, '').replace(/\s+(film series|film franchise|film trilogy|franchise|collection|series)$/i, '').trim();
  return name ? name.slice(0, 200) : null;
}

/** One credited actor: who they are at the source (for their page) and a photo if the source has one. */
export interface CastMember {
  name: string;
  character: string | null;
  personId?: string;
  photoUrl?: string | null;
}

export interface KnownFor {
  title: string;
  year: number | null;
  kind: 'movie' | 'show';
}

export interface PersonDetails {
  name: string | null;
  birthDate: string | null;
  deathDate: string | null;
  birthplace: string | null;
  bio: string | null;
  /** Where the biography text came from, for attribution ("Wikipedia", "TMDB"). */
  bioSource: string | null;
  photoUrl: string | null;
  knownFor: KnownFor[];
}

export interface EpisodeDetails {
  season: number;
  episode: number;
  title: string | null;
  overview: string | null;
  stillUrl: string | null;
}

/** Ids a title is known by elsewhere, as an NFO file lists them; each already checked for shape. */
export interface ExternalIds {
  imdb?: string;
  tmdb?: string;
  tvdb?: string;
  tvmaze?: string;
  wikidata?: string;
}

/** A ranked list a source publishes: what's trending this week, most popular, best rated. */
export type ChartName = 'trending' | 'popular' | 'topRated';

/** One title on a chart, best first; enough to find it in a library. */
export interface ChartEntry {
  id: string;
  title: string;
  /** The title in its original language, which a folder may be named by. */
  originalTitle: string | null;
  year: number | null;
}

export interface Provider {
  name: SourceName;
  /** Shown in the fix-match dialog and in Activity. */
  label: string;
  kinds: Kind[];
  search(kind: Kind, title: string, year: number | null): Promise<Candidate[]>;
  details(kind: Kind, id: string): Promise<Details | null>;
  /** This source's id for a title known by other ids (an NFO's), or null; exact, unlike a search by name. */
  lookup?(kind: Kind, ids: ExternalIds): Promise<string | null>;
  /** Episode titles, descriptions and stills for the given seasons of a show. */
  episodes?(id: string, seasons: number[]): Promise<EpisodeDetails[]>;
  /** How many episodes each regular season of a show has (specials left out), to place episodes numbered straight through. */
  seasonSizes?(id: string): Promise<Record<number, number>>;
  /** Details for a person this source credited in a cast. */
  person?(id: string): Promise<PersonDetails | null>;
  /** A ranked list of titles, `pages` of 20. */
  chart?(kind: Kind, chart: ChartName, pages: number): Promise<ChartEntry[]>;
  /** Every poster, backdrop and logo the source has for a title, for an admin to choose from. */
  images?(kind: Kind, id: string): Promise<ImageOption[]>;
}

/** One piece of artwork a source offers. */
export interface ImageOption {
  type: 'poster' | 'backdrop' | 'logo';
  /** Full size, to download when chosen. */
  url: string;
  /** A small copy, for the picker. */
  preview: string;
  width: number | null;
  height: number | null;
  /** The language of any text in it (ISO 639-1), or null for none. */
  language: string | null;
}

/** A date as `YYYY-MM-DD`, or null; accepts Wikidata's `+1974-08-09T00:00:00Z` form. */
export function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\+?(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match || match[2] === '00' || match[3] === '00') return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** A failure worth retrying on a later scan (unreachable, rate limited, server error). */
export class NetworkError extends Error {}

export const USER_AGENT = 'Kino/0.2 (self-hosted media server)';
const MAX_JSON_BYTES = 8 * 1024 * 1024;

/** Request pacing; tests set these to zero so they don't sleep. */
export const retryTiming = {
  /** The wait before retry number `attempt` (0-based): Retry-After when given, else 1 s, 2 s, 4 s; at most 15 s. */
  delayMs: (attempt: number, retryAfter: string | null): number => Math.min(Number(retryAfter) > 0 ? Number(retryAfter) * 1000 : 1000 * 2 ** attempt, 15_000),
  /** The least time between two requests to the same host. */
  gapMs: 200,
};

const RETRIES = 3;
/** When each host may next be asked; a rate limit pushes it back for every request to that host. */
const nextSlot = new Map<string, number>();

/**
 * Which rate limit a host falls under. Wikimedia counts its sites together
 * (Wikidata, Wikipedia, Commons and its image servers), so they share a queue.
 */
function limiterFor(host: string): string {
  return /(^|\.)(wikidata|wikipedia|wikimedia)\.org$/.test(host) ? 'wikimedia' : host;
}

/** Services that ask for more room than the usual gap: MusicBrainz allows one request a second. */
const HOST_GAPS: Record<string, number> = { 'musicbrainz.org': 1100 };

async function waitForSlot(host: string): Promise<void> {
  const key = limiterFor(host);
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(key) ?? 0);
  nextSlot.set(key, at + (retryTiming.gapMs ? Math.max(retryTiming.gapMs, HOST_GAPS[key] ?? 0) : 0));
  if (at > now) await new Promise(resolve => setTimeout(resolve, at - now));
}

/**
 * Fetches a URL politely: requests to a service are spaced out, and a rate
 * limit or server error is retried after a wait (honouring Retry-After) that
 * holds back every request to that service, not just this one. Returns the
 * last response, or null when the host could not be reached at all.
 */
export async function politeFetch(url: string | URL, headers: Record<string, string>, timeoutMs = 15_000): Promise<Response | null> {
  const host = new URL(url).hostname;
  let response: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    await waitForSlot(host);
    try {
      response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    } catch {
      response = null;
    }
    const transient = !response || response.status === 429 || response.status >= 500;
    if (!transient || attempt >= RETRIES) return response;
    await response?.body?.cancel().catch(() => {});
    const delay = retryTiming.delayMs(attempt, response?.headers.get('retry-after') ?? null);
    const key = limiterFor(host);
    nextSlot.set(key, Math.max(nextSlot.get(key) ?? 0, Date.now() + delay));
  }
}

/**
 * Fetches JSON; null for 404, {@link NetworkError} for transient failures, Error for the rest.
 * Free services such as Wikimedia's throttle bursts, so this goes through {@link politeFetch}.
 */
export async function getJson(url: string | URL, headers: Record<string, string> = {}): Promise<unknown> {
  const host = new URL(url).hostname;
  const response = await politeFetch(url, { Accept: 'application/json', ...headers });
  if (!response) throw new NetworkError(`${host} unreachable`);
  if (response.status === 404) return null;
  if (response.status === 429 || response.status >= 500) {
    const action = new URL(url).searchParams.get('action');
    throw new NetworkError(`${host}${new URL(url).pathname}${action ? ` (${action})` : ''} HTTP ${response.status}${response.headers.get('retry-after') ? `, retry after ${response.headers.get('retry-after')} s` : ''}`);
  }
  if (!response.ok) throw new Error(`${host} HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_JSON_BYTES) throw new Error('Metadata response too large');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${host} sent something that isn't JSON`);
  }
}

export function yearOf(date: unknown): number | null {
  const year = typeof date === 'string' ? Number(date.replace(/^\+/, '').slice(0, 4)) : NaN;
  return Number.isInteger(year) && year > 1800 && year < 2200 ? year : null;
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', '#39': "'", apos: "'", nbsp: ' ', lt: '', gt: '' };

/**
 * Plain text from the small HTML fragments TVmaze uses for summaries.
 *
 * Entities are decoded in one pass, so `&amp;lt;` stays `&lt;` instead of
 * being decoded twice, and every angle bracket left afterwards is dropped, so
 * no tag can survive whatever the input. Kino shows this as text either way.
 */
export function stripHtml(html: unknown): string | null {
  if (typeof html !== 'string') return null;
  let stripped = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p>/gi, '\n\n');
  // Repeated until nothing changes, so `<scr<b>ipt>` cannot rebuild a tag.
  for (let previous = ''; previous !== stripped;) {
    previous = stripped;
    stripped = stripped.replace(/<[^<>]*>/g, '');
  }
  const text = stripped
    .replace(/[<>]/g, '')
    .replace(/&(amp|quot|#39|apos|nbsp|lt|gt);/g, (_, name: string) => ENTITIES[name] ?? '')
    .trim();
  return text || null;
}

export const str = (value: unknown, max = 500): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/** Lowercase letters and digits only, without a leading article or a trailing "(US)"-style note: "The Office (US)" → "office". */
export function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/^(the|a|an)\s+/, '').replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Dice similarity of two titles' letter pairs, from 0 (nothing shared) to 1 (identical). */
export function titleSimilarity(a: string, b: string): number {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const pairs = (text: string) => {
    const counts = new Map<string, number>();
    for (let index = 0; index < text.length - 1; index++) counts.set(text.slice(index, index + 2), (counts.get(text.slice(index, index + 2)) ?? 0) + 1);
    return counts;
  };
  const leftPairs = pairs(left);
  let shared = 0;
  for (const [pair, count] of pairs(right)) shared += Math.min(count, leftPairs.get(pair) ?? 0);
  return (2 * shared) / (left.length - 1 + right.length - 1);
}

const MIN_SIMILARITY = 0.9;

/**
 * Picks the search result that is really this title, or none.
 *
 * Search services return loose matches ("Demo Show" finds "The Fledgling
 * Demon Lord's Starter Shop"), and a wrong poster is worse than no poster, so
 * a result must have a near-identical title and, when both years are known,
 * a year within one of the file's. Among those, exact titles and years win.
 */
export function bestCandidate(candidates: Candidate[], title: string, year: number | null): Candidate | null {
  const scored = candidates.flatMap((candidate, index) => {
    const similarity = titleSimilarity(candidate.title, title);
    if (similarity < MIN_SIMILARITY) return [];
    if (year && candidate.year && Math.abs(candidate.year - year) > 1) return [];
    let score = similarity * 100 - index;
    if (year && candidate.year) score += candidate.year === year ? 50 : 20;
    return [{ candidate, score }];
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.candidate ?? null;
}

// Different sources name the same genres differently; these map to one vocabulary.
const GENRE_ALIASES: Record<string, string[]> = {
  'science-fiction': ['Science Fiction'],
  'sci-fi': ['Science Fiction'],
  'scifi': ['Science Fiction'],
  'sci-fi & fantasy': ['Science Fiction', 'Fantasy'],
  'action & adventure': ['Action', 'Adventure'],
  'war & politics': ['War', 'Politics'],
  'kids': ['Family'],
  'children': ['Family'],
  'anime': ['Animation', 'Anime'],
  'suspense': ['Thriller'],
  'romantic': ['Romance'],
  'musical': ['Music'],
};

/** One spelling per genre, title-cased, combined genres split, duplicates removed, at most eight. */
export function normalizeGenres(genres: string[]): string[] {
  const result: string[] = [];
  for (const raw of genres) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const names = GENRE_ALIASES[key] ?? [raw.trim().replace(/\b\p{L}/gu, char => char.toUpperCase())];
    for (const name of names) if (!result.includes(name)) result.push(name);
  }
  return result.slice(0, 8);
}
