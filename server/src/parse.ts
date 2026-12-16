/**
 * Turns media file and folder names into titles, years, and episode numbers.
 *
 * Follows the common naming conventions:
 * - Movies: `Movies/Title (Year)/Title (Year).mkv`, or a loose `Title.Year.1080p.mkv`.
 * - Shows: `Shows/Show Name (Year)/Season 01/Show Name - S01E02 - Episode.mkv`;
 *   `S01x02` and `1x02` numbering are accepted too, and the show is always the top-level folder.
 *   Names without a season ({@link parseLooseEpisode}) are numbered by the scanner.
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
  /** For an episode numbered straight through the show (`Pocket Monsters 145`): that number. */
  absolute?: number;
}

/**
 * Places an episode numbered straight through the show in its season, by how
 * many episodes each season has: with seasons of 48 and 45, episode 50 is
 * season 2 episode 2. Past the last known season, it stays as it is.
 */
export function placeAbsolute(absolute: number, sizes: Record<number, number> | null): { season: number; episode: number } {
  let left = absolute;
  for (const season of Object.keys(sizes ?? {}).map(Number).sort((a, b) => a - b)) {
    const size = sizes![season]!;
    if (left <= size) return { season, episode: left };
    left -= size;
  }
  return { season: 1, episode: absolute };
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

/** Parses `S01E02`, `s1e2`, `S01x02` or `1x02` out of an episode file name, with any trailing episode title. */
export function parseEpisode(fileName: string): ParsedEpisode | null {
  const base = cleanName(path.parse(fileName).name);
  const match = /\bs(\d{1,2})\s?e(\d{1,3})(?:\s?-?\s?e\d{1,3})*\b/i.exec(base)
    ?? /\bs(\d{1,2})\s?x(\d{1,3})\b/i.exec(base)
    ?? /\b(\d{1,2})x(\d{1,3})\b/i.exec(base);
  if (!match) return null;
  let rest = base.slice(match.index + match[0].length).replace(/^[\s-]+/, '');
  const noise = rest.search(NOISE);
  if (noise >= 0) rest = rest.slice(0, noise);
  rest = rest.replace(/[\s-]+$/, '').trim();
  return { season: Number(match[1]), episode: Number(match[2]), title: rest || null };
}

export interface LooseEpisode {
  episode: number;
  title: string | null;
}

/**
 * Episode numbers without a season, in the order they're tried: `Episode 5`,
 * `Ep 05`, `E05`, `Part 2`, anime's `Show - 141`, and a number ending the name
 * (`Pocket Monsters 145`, `The Reckoning-1`). Release groups, checksums and
 * anything in brackets are left out first, and a year is never an episode.
 */
export function parseLooseEpisode(fileName: string): LooseEpisode | null {
  let text = cleanName(path.parse(fileName).name.replace(/\([^)]*\)/g, ' ')).replace(/\s+/g, ' ').trim();
  const noise = text.search(NOISE);
  if (noise > 0) text = text.slice(0, noise).replace(/[\s-]+$/, '');
  const patterns = [
    /\b(?:episode|ep)\.?\s*(\d{1,4})\b/i,
    /\bE(\d{2,4})\b/,
    /\b(?:part|pt)\.?\s*(\d{1,3})\b/i,
    /\s-\s(\d{1,4})(?:v\d)?\b/,
    /[\s_-](\d{1,4})(?:v\d)?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const number = Number(match[1]);
    if (match[1]!.length === 4 && number >= 1900 && number <= 2099) continue;
    if (number === 0 && pattern !== patterns[0]) continue;
    const rest = text.slice(match.index + match[0].length).replace(/^[\s:.-]+/, '').trim();
    return { episode: number, title: rest || null };
  }
  return null;
}

/** Whether a name is a special: `Special`, `Christmas Special`, `OVA`. */
export function isSpecial(fileName: string): boolean {
  return /\b(?:special|ova)\b/i.test(path.parse(fileName).name);
}

/** A date in a file name, as yt-dlp and cameras write it: `20231005`, `2023-10-05`, `2023.10.05`. */
export function dateInName(fileName: string): number | null {
  const match = /(?:^|\D)((?:19|20)\d{2})[-._]?(0[1-9]|1[0-2])[-._]?(0[1-9]|[12]\d|3[01])(?:\D|$)/.exec(path.parse(fileName).name);
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

/** An episode title from a file name with no number in it: the name, without bracketed tags such as yt-dlp's `[video id]`. */
export function titleFromName(fileName: string): string {
  return cleanName(path.parse(fileName).name) || path.parse(fileName).name;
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
