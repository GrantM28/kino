/**
 * Subtitle files that sit beside a video, and conversion to WebVTT, the only
 * format a browser's `<track>` element reads.
 *
 * A sidecar belongs to a video when its name starts with the video's name:
 * `Movie (2010).srt`, `Movie (2010).en.srt`, `Movie (2010).eng.forced.srt`,
 * `Movie (2010).English.sdh.vtt`. The tokens after the video name give the
 * language and the forced / hearing-impaired flags.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';

export const SUBTITLE_EXTENSIONS = new Set(['.srt', '.vtt']);

export interface SidecarInfo {
  language: string | null;
  label: string;
  forced: boolean;
  hearingImpaired: boolean;
}

export interface SubtitleView {
  id: number;
  language: string | null;
  label: string;
  forced: boolean;
  hearingImpaired: boolean;
  url: string;
}

// ISO 639-2 codes and English names that commonly appear in subtitle names, mapped to ISO 639-1.
const LANGUAGE_ALIASES: Record<string, string> = {
  eng: 'en', english: 'en', spa: 'es', spanish: 'es', español: 'es', fre: 'fr', fra: 'fr', french: 'fr', ger: 'de', deu: 'de', german: 'de',
  ita: 'it', italian: 'it', por: 'pt', portuguese: 'pt', pob: 'pt-BR', dut: 'nl', nld: 'nl', dutch: 'nl', swe: 'sv', swedish: 'sv',
  nor: 'no', norwegian: 'no', dan: 'da', danish: 'da', fin: 'fi', finnish: 'fi', pol: 'pl', polish: 'pl', rus: 'ru', russian: 'ru',
  jpn: 'ja', japanese: 'ja', kor: 'ko', korean: 'ko', chi: 'zh', zho: 'zh', chinese: 'zh', ara: 'ar', arabic: 'ar', heb: 'he', hebrew: 'he',
  hin: 'hi', hindi: 'hi', tur: 'tr', turkish: 'tr', gre: 'el', ell: 'el', greek: 'el', cze: 'cs', ces: 'cs', czech: 'cs', hun: 'hu',
  hungarian: 'hu', rum: 'ro', ron: 'ro', romanian: 'ro', ukr: 'uk', ukrainian: 'uk', vie: 'vi', vietnamese: 'vi', tha: 'th', thai: 'th',
  ind: 'id', indonesian: 'id',
};

const displayNames = new Intl.DisplayNames(['en'], { type: 'language' });

export function normalizeLanguage(token: string): string | null {
  const lower = token.toLowerCase();
  if (LANGUAGE_ALIASES[lower]) return LANGUAGE_ALIASES[lower];
  if (/^[a-z]{2}(-[a-z]{2})?$/i.test(token)) {
    const [base, region] = token.split('-');
    const code = region ? `${base!.toLowerCase()}-${region.toUpperCase()}` : base!.toLowerCase();
    try {
      // Intl echoes back codes it does not know; only accept ones it can name.
      return displayNames.of(code) !== code ? code : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Reads the language and flags from the part of a subtitle name after the video's own name. */
export function parseSidecar(videoBase: string, subtitleFile: string): SidecarInfo | null {
  const parsed = path.parse(subtitleFile);
  if (!SUBTITLE_EXTENSIONS.has(parsed.ext.toLowerCase())) return null;
  if (!parsed.name.toLowerCase().startsWith(videoBase.toLowerCase())) return null;
  const rest = parsed.name.slice(videoBase.length);
  // Tags follow a dot; anything else (`Movie 2.en.srt`) is a different video's name.
  if (rest && !rest.startsWith('.')) return null;
  const tokens = rest.split(/[._\s]+/).filter(Boolean).flatMap(token => (token.includes('-') && !normalizeLanguage(token) ? token.split('-') : [token]));
  let language: string | null = null;
  let forced = false;
  let hearingImpaired = false;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'forced' || lower === 'foreign') forced = true;
    else if (['sdh', 'cc', 'hi'].includes(lower) && (lower !== 'hi' || language)) hearingImpaired = true;
    else if (!language) language = normalizeLanguage(token);
  }
  const name = language ? displayNames.of(language) ?? language : 'Unknown language';
  const flags = [forced ? 'Forced' : '', hearingImpaired ? 'SDH' : ''].filter(Boolean).join(', ');
  return { language, label: flags ? `${name} (${flags})` : name, forced, hearingImpaired };
}

/** Replaces the stored sidecars of one video with those found among its folder's files. */
export function syncSidecars(db: Db, itemId: number, videoFile: string, folderFiles: string[]): void {
  const base = path.parse(videoFile).name;
  const found = new Map<string, SidecarInfo>();
  for (const name of folderFiles) {
    const info = parseSidecar(base, name);
    if (info) found.set(path.join(path.dirname(videoFile), name), info);
  }
  const existing = db.prepare('SELECT id, path FROM subtitles WHERE item_id = ?').all(itemId) as { id: number; path: string }[];
  for (const row of existing) if (!found.has(row.path)) db.prepare('DELETE FROM subtitles WHERE id = ?').run(row.id);
  for (const [file, info] of found) {
    db.prepare(
      `INSERT INTO subtitles (item_id, path, language, label, forced, hearing_impaired, format) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET item_id = excluded.item_id, language = excluded.language, label = excluded.label, forced = excluded.forced, hearing_impaired = excluded.hearing_impaired`,
    ).run(itemId, file, info.language, info.label, info.forced ? 1 : 0, info.hearingImpaired ? 1 : 0, path.extname(file).slice(1).toLowerCase());
  }
}

export function listSubtitles(db: Db, itemId: number): SubtitleView[] {
  const rows = db.prepare('SELECT id, language, label, forced, hearing_impaired FROM subtitles WHERE item_id = ? ORDER BY forced DESC, label').all(itemId) as {
    id: number; language: string | null; label: string; forced: number; hearing_impaired: number;
  }[];
  return rows.map(row => ({
    id: row.id,
    language: row.language,
    label: row.label,
    forced: row.forced === 1,
    hearingImpaired: row.hearing_impaired === 1,
    url: `/api/subtitles/${row.id}.vtt`,
  }));
}

/** A sidecar's file and the item it belongs to, so callers can check access to the item. */
export function subtitlePath(db: Db, id: number): { path: string; itemId: number } | null {
  const row = db.prepare('SELECT path, item_id FROM subtitles WHERE id = ?').get(id) as { path: string; item_id: number } | undefined;
  return row ? { path: row.path, itemId: row.item_id } : null;
}

/** Decodes subtitle bytes as UTF-8, falling back to Windows-1252, which most non-UTF-8 SRT files use. */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.replace(/^﻿/, '');
}

/** Converts SubRip (SRT) text to WebVTT. Cue numbers are dropped and `,` in timestamps becomes `.`. */
export function srtToVtt(srt: string): string {
  const blocks = srt.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  const cues: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex === -1) continue;
    const timing = lines[timingIndex]!.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2').replace(/(^|\s)(\d:)/g, '$10$2');
    const text = lines.slice(timingIndex + 1).join('\n').replace(/\{\\an?\d+\}/g, '');
    if (text.trim()) cues.push(`${timing}\n${text}`);
  }
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export async function readAsVtt(file: string): Promise<string> {
  const text = decodeText(await fs.readFile(file));
  return path.extname(file).toLowerCase() === '.vtt' ? text : srtToVtt(text);
}
