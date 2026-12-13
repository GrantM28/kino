/**
 * NFO files: the XML metadata Kodi, Jellyfin, Emby, tinyMediaManager and
 * Radarr/Sonarr write beside media.
 *
 * - Movies: `<video file name>.nfo` or `movie.nfo` in the movie's folder.
 * - Shows: `tvshow.nfo` in the show's folder.
 * - Episodes: `<episode file name>.nfo`.
 *
 * What an NFO says is the library owner's own choice, so its fields win over
 * what an online source says, and its ids (IMDb, TMDB, TVDB, TVmaze,
 * Wikidata) match a title exactly instead of searching by name. A "URL NFO"
 * that only holds an IMDb or TMDB link counts for its id.
 *
 * Parsing is deliberately small: only plain elements are read, entities are
 * decoded in one pass (no DTDs, no external entities, nothing fetched), and
 * files over {@link MAX_NFO_BYTES} are ignored.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExternalIds } from './providers/types.ts';
import { youtubeIdFromUrl } from './trailers.ts';

const MAX_NFO_BYTES = 1024 * 1024;

export type NfoIds = ExternalIds;

export interface NfoData {
  kind: 'movie' | 'show' | 'episode' | null;
  title: string | null;
  year: number | null;
  plot: string | null;
  tagline: string | null;
  /** A YouTube video id from `<trailer>`, when it points at YouTube. */
  trailer: string | null;
  contentRating: string | null;
  genres: string[];
  rating: number | null;
  cast: { name: string; character: string | null }[];
  ids: NfoIds;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Element text with CDATA unwrapped, character and the five XML entities decoded (once), markup dropped, and whitespace tidied. */
function text(raw: string): string {
  let stripped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data: string) => data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  // Markup inside a field is dropped, repeatedly, so none can be rebuilt by the stripping.
  for (let previous = ''; previous !== stripped;) {
    previous = stripped;
    stripped = stripped.replace(/<[^<>]*>/g, '');
  }
  return stripped
    .replace(/[<>]/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (match, name: string) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
      }
      return ENTITIES[name.toLowerCase()] ?? match;
    })
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Every occurrence of a direct `<tag ...>...</tag>` in `xml`, as [attributes, inner text]. */
function elements(xml: string, tag: string): [string, string][] {
  const found: [string, string][] = [];
  const pattern = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'gi');
  for (const match of xml.matchAll(pattern)) found.push([match[1] ?? '', match[2] ?? '']);
  return found;
}

function first(xml: string, tag: string, max = 2000): string | null {
  for (const [, inner] of elements(xml, tag)) {
    const value = text(inner);
    if (value) return value.slice(0, max);
  }
  return null;
}

function attribute(attributes: string, name: string): string | null {
  return new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(attributes)?.[1]?.trim().toLowerCase() ?? null;
}

const IMDB = /\b(tt\d{7,10})\b/;

/** Ids, checked for shape so they can go into a request URL as they are. */
function cleanIds(raw: Record<string, string | null | undefined>): NfoIds {
  const ids: NfoIds = {};
  const imdb = IMDB.exec(raw.imdb ?? '')?.[1];
  if (imdb) ids.imdb = imdb;
  for (const key of ['tmdb', 'tvdb', 'tvmaze'] as const) if (/^\d{1,10}$/.test(raw[key] ?? '')) ids[key] = raw[key]!;
  if (/^Q\d{1,12}$/.test(raw.wikidata ?? '')) ids.wikidata = raw.wikidata!;
  return ids;
}

/** The MPAA-style rating from "Rated R", "US:PG-13" or "R"; other countries' ratings are kept as written. */
export function nfoContentRating(value: string | null): string | null {
  if (!value) return null;
  const us = /\b(NC-17|PG-13|PG|G|R|TV-MA|TV-14|TV-PG|TV-Y7|TV-Y|TV-G|NR)\b/.exec(value.toUpperCase());
  if (us) return us[1]!;
  const cleaned = value.replace(/^Rated\s+/i, '').trim();
  return cleaned && cleaned.length <= 12 ? cleaned : null;
}

/** Reads NFO text. Null when it is neither recognizable XML nor a URL NFO with an id. */
export function parseNfo(content: string): NfoData | null {
  // Comments are removed until none are left, so removing one can't form another.
  let xml = content;
  for (let previous = ''; previous !== xml;) {
    previous = xml;
    xml = xml.replace(/<!--[\s\S]*?-->/g, '');
  }
  xml = xml.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '');
  const root = /<(movie|tvshow|episodedetails)[\s>]/i.exec(xml);
  if (!root) {
    // A URL NFO: just a link to the title's page.
    const ids = cleanIds({ imdb: IMDB.exec(content)?.[1], tmdb: /themoviedb\.org\/(?:movie|tv)\/(\d+)/.exec(content)?.[1] });
    return Object.keys(ids).length ? { kind: null, title: null, year: null, plot: null, tagline: null, trailer: null, contentRating: null, genres: [], rating: null, cast: [], ids } : null;
  }
  // The tag is one of three fixed names, never text from the file, before it goes into a pattern.
  const name = root[1]!.toLowerCase();
  const tag = name === 'movie' ? 'movie' : name === 'tvshow' ? 'tvshow' : 'episodedetails';
  const kind = tag === 'movie' ? 'movie' : tag === 'tvshow' ? 'show' : 'episode';
  // Only the first root element; a multi-episode file's later entries are ignored.
  const body = elements(xml, tag)[0]?.[1] ?? '';
  // Actor and set blocks hold their own <name>/<title>, so fields are read with them removed.
  const actors = elements(body, 'actor');
  const own = body.replace(/<(actor|set|ratings|fileinfo|thumb|fanart)(\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, '');

  const raw: Record<string, string | null> = {
    imdb: first(own, 'imdbid') ?? first(own, 'imdb_id'),
    tmdb: first(own, 'tmdbid'),
    tvdb: first(own, 'tvdbid'),
    tvmaze: first(own, 'tvmazeid'),
    wikidata: null,
  };
  for (const [attributes, inner] of elements(own, 'uniqueid')) {
    const type = attribute(attributes, 'type');
    if (type && type in raw && !raw[type]) raw[type] = text(inner);
  }
  // Old NFOs put the IMDb id in <id>.
  if (!raw.imdb) raw.imdb = first(own, 'id');

  const premiered = first(own, 'premiered') ?? first(own, 'aired') ?? first(own, 'releasedate');
  const yearValue = Number(first(own, 'year') ?? premiered?.slice(0, 4));
  let rating = Number(first(own, 'rating'));
  if (!(rating > 0)) {
    // Newer NFOs: <ratings><rating name="imdb" default="true"><value>8.7</value>...
    const ratings = elements(body, 'ratings')[0]?.[1] ?? '';
    const blocks = elements(ratings, 'rating');
    const chosen = blocks.find(([attributes]) => attribute(attributes, 'default') === 'true') ?? blocks[0];
    rating = chosen ? Number(first(chosen[1], 'value')) : NaN;
  }

  return {
    kind,
    title: first(own, 'title', 300),
    year: Number.isInteger(yearValue) && yearValue > 1800 && yearValue < 2200 ? yearValue : null,
    plot: first(own, 'plot', 5000) ?? first(own, 'outline', 5000),
    tagline: first(own, 'tagline', 500),
    trailer: youtubeIdFromUrl(first(own, 'trailer', 500)),
    contentRating: nfoContentRating(first(own, 'mpaa', 100) ?? first(own, 'certification', 100)),
    genres: [...new Set(elements(own, 'genre').flatMap(([, inner]) => text(inner).split(/\s*[/|,]\s*/)).filter(genre => genre && genre.length <= 60))].slice(0, 12),
    rating: rating > 0 && rating <= 10 ? Math.round(rating * 10) / 10 : null,
    cast: actors
      .map(([, inner]) => ({ name: first(inner, 'name', 200) ?? '', character: first(inner, 'role', 200) }))
      .filter(member => member.name)
      .slice(0, 30),
    ids: cleanIds(raw),
  };
}

/** The NFO files that may describe an item, most specific first. */
export function nfoCandidates(kind: 'movie' | 'show' | 'episode', file: string | null, ownFolder: string | null): string[] {
  const candidates: string[] = [];
  if (kind !== 'show' && file) candidates.push(path.join(path.dirname(file), `${path.parse(file).name}.nfo`));
  if (kind === 'movie' && ownFolder) candidates.push(path.join(ownFolder, 'movie.nfo'));
  if (kind === 'show' && ownFolder) candidates.push(path.join(ownFolder, 'tvshow.nfo'));
  return candidates;
}

/** The first readable NFO for an item, parsed; null when there is none. */
export async function readNfo(kind: 'movie' | 'show' | 'episode', file: string | null, ownFolder: string | null): Promise<NfoData | null> {
  for (const candidate of nfoCandidates(kind, file, ownFolder)) {
    let content: string;
    try {
      // Checked and read through one handle, so the file checked is the file read.
      const handle = await fs.open(candidate, 'r');
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_NFO_BYTES) continue;
        content = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    const parsed = parseNfo(content);
    if (parsed) return parsed;
  }
  return null;
}
