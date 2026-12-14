/**
 * Turns media file and folder names into titles, years, and episode numbers.
 *
 * Follows the common naming conventions:
 * - Movies: `Movies/Title (Year)/Title (Year).mkv`, or a loose `Title.Year.1080p.mkv`.
 * - Shows: `Shows/Show Name (Year)/Season 01/Show Name - S01E02 - Episode.mkv`;
 *   `1x02` numbering is accepted too, and the show is always the top-level folder.
 */
import path from 'node:path';

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ts', '.m2ts', '.wmv', '.mpg', '.mpeg']);

export interface ParsedTitle {
  title: string;
  year: number | null;
}

export interface ParsedEpisode {
  season: number;
  episode: number;
  title: string | null;
}

// Release-name tokens; everything from the first one on is noise, not title.
const NOISE = /\b(2160p|1080p|720p|576p|480p|4k|uhd|hdr10?|dv|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|web|hdtv|dvdrip|remux|x264|x265|h\.?264|h\.?265|hevc|av1|aac|ac3|dts|atmos|10bit|proper|repack|extended|unrated|imax|remastered|uncut|criterion|regraded|hdrip|dvdscr|xvid|divx|multi|vff|vfq|vfi|vostfr|truefrench)\b/i;

/**
 * Season packs: `S01`, `S01-S03`, `S01E01`, `Season 1`, `Seasons 1-3`. The
 * name ends where one starts (`From Scratch 2022 S01 COMPLETE`).
 */
const SEASON_PACK = /\s(?:S\d{1,2}(?:E\d{1,3})?(?:\s?-\s?S?\d{1,2})?|Seasons?\s?\d{1,2}(?:\s?(?:-|to|&)\s?\d{1,2})?)\b/i;
/** "Complete" as a pack label: before series/seasons/collection, or at the very end. Not "A Complete Unknown". */
const COMPLETE = /\s(?:the\s)?complete(?:\s(?:series|seasons|collection|box\s?set)\b.*|\s*$)/i;

/**
 * A name with its separators turned into spaces. Release names
 * (`The.Matrix.1999.1080p`) use dots as spaces, but a name that already has
 * spaces keeps the dots that belong to the title (`Dr. Caligari`, `E.T.`,
 * `Mr. & Mrs. Smith`), since searches fail without them; only a dot directly
 * joining two longer words (`1999.1080p`) is still a separator.
 */
export function cleanName(raw: string): string {
  const spaced = /\s/.test(raw.trim());
  return (spaced ? raw.replace(/_+/g, ' ').replace(/\.(?=[\p{L}\p{N}]{2,})/gu, ' ') : raw.replace(/[._]+/g, ' '))
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parses a movie or show name such as `The Matrix (1999)` or `The.Matrix.1999.1080p.BluRay`. */
export function parseTitle(name: string): ParsedTitle {
  let text = cleanName(name);
  for (const pack of [SEASON_PACK, COMPLETE]) {
    const at = text.search(pack);
    if (at > 0) text = text.slice(0, at);
  }
  const noise = text.search(NOISE);
  if (noise > 0) text = text.slice(0, noise);
  const yearMatch =
    /^(.*?)[\s(\[-]*((?:19|20)\d{2})[)\]]?\s*$/.exec(text.trim()) ??
    /^(.*?)\s*\(((?:19|20)\d{2})\)/.exec(text) ??
    // A year followed by a few short upper-case codes: `John Wick 2014 KK650`, `Looper 2012 ITA-ENG-SPA`, `Heat 1995 DC`.
    /^(.*?)\s((?:19|20)\d{2})(?:\s+[A-Z0-9][A-Z0-9-]+){1,3}$/.exec(text.trim());
  // A number past next year is part of the title (`Blade Runner 2049`), not a release year.
  if (yearMatch && yearMatch[1]!.trim() && Number(yearMatch[2]) <= new Date().getFullYear() + 1) {
    return { title: yearMatch[1]!.replace(/[\s(-]+$/, '').trim(), year: Number(yearMatch[2]) };
  }
  return { title: text.replace(/[\s(-]+$/, '').trim() || cleanName(name), year: null };
}

/** Parses `S01E02`, `s1e2`, or `1x02` out of an episode file name, with any trailing episode title. */
export function parseEpisode(fileName: string): ParsedEpisode | null {
  const base = cleanName(path.parse(fileName).name);
  const match = /\bs(\d{1,2})\s?e(\d{1,3})(?:\s?-?\s?e\d{1,3})*\b/i.exec(base) ?? /\b(\d{1,2})x(\d{1,3})\b/i.exec(base);
  if (!match) return null;
  let rest = base.slice(match.index + match[0].length).replace(/^[\s-]+/, '');
  const noise = rest.search(NOISE);
  if (noise >= 0) rest = rest.slice(0, noise);
  rest = rest.replace(/[\s-]+$/, '').trim();
  return { season: Number(match[1]), episode: Number(match[2]), title: rest || null };
}

/** Reads a season number from a folder such as `Season 2`, `S02`, or `Specials` (season 0). */
export function parseSeasonFolder(folder: string): number | null {
  if (/^specials?$/i.test(folder.trim())) return 0;
  const match = /^(?:season|series|s)\s*(\d{1,3})$/i.exec(cleanName(folder));
  return match ? Number(match[1]) : null;
}

/** A lowercase title with a leading article removed, used for alphabetical ordering. */
export function sortTitle(title: string): string {
  return title.toLowerCase().replace(/^(the|a|an)\s+/, '');
}
