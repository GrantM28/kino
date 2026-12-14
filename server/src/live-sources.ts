/**
 * Where live TV channels and their guide come from:
 * - an HDHomeRun tuner on the network, through its own HTTP API
 *   (`discover.json`, `lineup.json`), with its guide from SiliconDust's guide
 *   service (keyed by the tuner's own DeviceAuth) unless an XMLTV guide is set;
 * - an M3U playlist (IPTV), with its guide from an XMLTV file named in the
 *   playlist (`x-tvg-url`) or set by hand.
 *
 * Only an admin can add a source. Fetches are plain HTTP(S) with a timeout and
 * a size cap; guide files may be gzipped. Nothing here is passed to a shell.
 */
import { gunzipSync } from 'node:zlib';

export interface SourceChannel {
  number: string;
  name: string;
  streamUrl: string;
  logo: string | null;
  /** The XMLTV channel id (`tvg-id`), or the HDHomeRun guide number. */
  guideId: string | null;
  group: string | null;
}

export interface GuideProgram {
  /** Matches {@link SourceChannel.guideId}, or failing that a channel's number or name. */
  channel: string;
  start: number;
  end: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  category: string | null;
  season: number | null;
  episode: number | null;
  /** Whether it's a first showing rather than a repeat, when the guide says. */
  isNew: boolean;
}

const MAX_PLAYLIST_BYTES = 20 << 20;
const MAX_GUIDE_BYTES = 200 << 20;

/** Fetches a URL as text: HTTP(S) only, with a timeout and a size cap, unzipping gzip. */
export async function fetchText(url: string, maxBytes = MAX_PLAYLIST_BYTES, timeoutMs = 30_000): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${url} isn't a web address.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Only http:// and https:// addresses work here.');
  const response = await fetch(parsed, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (!response.ok) throw new Error(`${parsed.host} answered ${response.status}.`);
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) throw new Error(`${parsed.host} sent more than ${maxBytes >> 20} MB.`);
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`${parsed.host} sent more than ${maxBytes >> 20} MB.`);
    }
    chunks.push(value);
  }
  let bytes = Buffer.concat(chunks);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, { maxOutputLength: MAX_GUIDE_BYTES });
  return bytes.toString('utf8');
}

// ---- M3U --------------------------------------------------------------------

/** Channels in an M3U playlist, and the guide its header names (`x-tvg-url`), if any. */
export function parseM3u(text: string): { channels: SourceChannel[]; guideUrl: string | null } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map(line => line.trim());
  const header = lines.find(line => line.startsWith('#EXTM3U')) ?? '';
  const guideUrl = attribute(header, 'x-tvg-url') ?? attribute(header, 'url-tvg');
  const channels: SourceChannel[] = [];
  let pending: { name: string; info: string } | null = null;
  let group: string | null = null;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const comma = findTitleComma(line);
      pending = { name: comma >= 0 ? line.slice(comma + 1).trim() : '', info: comma >= 0 ? line.slice(0, comma) : line };
      continue;
    }
    if (line.startsWith('#EXTGRP:')) {
      group = line.slice(8).trim() || null;
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!/^(https?|rtmp|rtsp|udp|rtp):\/\//i.test(line)) {
      pending = null;
      continue;
    }
    const info = pending?.info ?? '';
    const name = attribute(info, 'tvg-name') || pending?.name || `Channel ${channels.length + 1}`;
    channels.push({
      number: attribute(info, 'tvg-chno') ?? attribute(info, 'channel-number') ?? String(channels.length + 1),
      name: pending?.name || name,
      streamUrl: line,
      logo: attribute(info, 'tvg-logo'),
      guideId: attribute(info, 'tvg-id'),
      group: attribute(info, 'group-title') ?? group,
    });
    pending = null;
  }
  return { channels, guideUrl: guideUrl && /^https?:\/\//i.test(guideUrl) ? guideUrl.split(',')[0]!.trim() : null };
}

/** The comma that starts an #EXTINF line's title: the first one outside quotes. */
function findTitleComma(line: string): number {
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '"') quoted = !quoted;
    else if (line[index] === ',' && !quoted) return index;
  }
  return -1;
}

function attribute(text: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(text);
  return match?.[1]?.trim() || null;
}

// ---- XMLTV ------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
      if (entity[0] === '#') {
        const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
      }
      return ENTITIES[entity.toLowerCase()] ?? whole;
    })
    .trim();
}

/** `20261214193000 +0100` (seconds and offset optional) as milliseconds. */
export function parseXmltvTime(value: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4}|Z)?/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zone] = match;
  let time = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second ?? 0));
  if (zone && zone !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1;
    time -= sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5))) * 60_000;
  }
  return Number.isFinite(time) ? time : null;
}

/** The text of the first `<tag>` in `block`. */
function element(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return match ? decode(match[1]!) || null : null;
}

/**
 * A guide's channels (id and names) and programs from XMLTV. Programs that
 * ended before `since` are dropped, so a week-long file doesn't fill the
 * database with the past.
 */
export function parseXmltv(xml: string, since = 0): { channels: { id: string; names: string[]; icon: string | null }[]; programs: GuideProgram[] } {
  const channels: { id: string; names: string[]; icon: string | null }[] = [];
  for (const match of xml.matchAll(/<channel\s+id="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/gi)) {
    const names = [...match[2]!.matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/gi)].map(name => decode(name[1]!)).filter(Boolean);
    const icon = /<icon\s+src="([^"]+)"/i.exec(match[2]!)?.[1] ?? null;
    channels.push({ id: decode(match[1]!), names, icon });
  }
  const programs: GuideProgram[] = [];
  for (const match of xml.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/gi)) {
    const attributes = match[1]!;
    const body = match[2]!;
    const start = parseXmltvTime(/\bstart="([^"]+)"/.exec(attributes)?.[1] ?? '');
    const end = parseXmltvTime(/\bstop="([^"]+)"/.exec(attributes)?.[1] ?? '');
    const channel = /\bchannel="([^"]+)"/.exec(attributes)?.[1];
    const title = element(body, 'title');
    if (start === null || !channel || !title) continue;
    const stop = end ?? start + 30 * 60_000;
    if (stop < since) continue;
    // xmltv_ns counts from zero: "0.4." is season 1, episode 5.
    const ns = /<episode-num\s+system="xmltv_ns"[^>]*>([^<]*)</i.exec(body)?.[1];
    const onscreen = /<episode-num\s+system="onscreen"[^>]*>\s*S(\d+)\s*E(\d+)/i.exec(body);
    let season: number | null = null;
    let episode: number | null = null;
    if (ns) {
      const [s, e] = ns.split('.').map(part => Number(part.split('/')[0]?.trim()));
      season = Number.isFinite(s) && ns.split('.')[0]!.trim() !== '' ? s! + 1 : null;
      episode = Number.isFinite(e) && ns.split('.')[1]!.trim() !== '' ? e! + 1 : null;
    } else if (onscreen) {
      season = Number(onscreen[1]);
      episode = Number(onscreen[2]);
    }
    programs.push({
      channel: decode(channel),
      start,
      end: stop,
      title,
      subtitle: element(body, 'sub-title'),
      description: element(body, 'desc'),
      category: element(body, 'category'),
      season,
      episode,
      isNew: /<new\s*\/>/i.test(body) || (!/<previously-shown/i.test(body) && /<premiere/i.test(body)),
    });
  }
  return { channels, programs };
}

// ---- HDHomeRun --------------------------------------------------------------

export interface HdhrDevice {
  name: string;
  model: string | null;
  deviceId: string;
  deviceAuth: string | null;
  tunerCount: number;
  baseUrl: string;
  lineupUrl: string;
}

/** `192.168.1.20`, `hdhomerun.local` or `http://192.168.1.20:80/` as the tuner's base address. */
export function hdhrBase(address: string): string {
  const trimmed = address.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

export function parseHdhrDiscover(json: unknown, base: string): HdhrDevice {
  const data = json as Record<string, unknown>;
  if (!data || typeof data.DeviceID !== 'string') throw new Error("That address didn't answer like an HDHomeRun (no DeviceID in discover.json).");
  const baseUrl = typeof data.BaseURL === 'string' ? data.BaseURL.replace(/\/+$/, '') : base;
  return {
    name: typeof data.FriendlyName === 'string' ? data.FriendlyName : 'HDHomeRun',
    model: typeof data.ModelNumber === 'string' ? data.ModelNumber : null,
    deviceId: data.DeviceID,
    deviceAuth: typeof data.DeviceAuth === 'string' ? data.DeviceAuth : null,
    tunerCount: Number(data.TunerCount) || 2,
    baseUrl,
    lineupUrl: typeof data.LineupURL === 'string' ? data.LineupURL : `${baseUrl}/lineup.json`,
  };
}

/** The tuner's channels; encrypted (DRM) channels can't be played and are left out. */
export function parseHdhrLineup(json: unknown): SourceChannel[] {
  if (!Array.isArray(json)) throw new Error('The tuner sent no channel lineup. Run a channel scan on it first.');
  return json
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .filter(entry => typeof entry.GuideNumber === 'string' && typeof entry.URL === 'string' && !entry.DRM)
    .map(entry => ({
      number: entry.GuideNumber as string,
      name: typeof entry.GuideName === 'string' ? entry.GuideName : (entry.GuideNumber as string),
      streamUrl: entry.URL as string,
      logo: null,
      guideId: entry.GuideNumber as string,
      group: entry.HD ? 'HD' : null,
    }));
}

/** SiliconDust's guide, for a tuner's DeviceAuth: one page covers a few hours from `start`. */
export function hdhrGuideUrl(deviceAuth: string, start: number): string {
  return `https://api.hdhomerun.com/api/guide.php?DeviceAuth=${encodeURIComponent(deviceAuth)}&Start=${Math.floor(start / 1000)}`;
}

export function parseHdhrGuide(json: unknown): { programs: GuideProgram[]; logos: Map<string, string> } {
  const programs: GuideProgram[] = [];
  const logos = new Map<string, string>();
  if (!Array.isArray(json)) return { programs, logos };
  for (const channel of json as Record<string, unknown>[]) {
    const number = typeof channel?.GuideNumber === 'string' ? channel.GuideNumber : null;
    if (!number) continue;
    if (typeof channel.ImageURL === 'string') logos.set(number, channel.ImageURL);
    for (const show of Array.isArray(channel.Guide) ? (channel.Guide as Record<string, unknown>[]) : []) {
      const start = Number(show.StartTime) * 1000;
      const end = Number(show.EndTime) * 1000;
      if (!Number.isFinite(start) || !Number.isFinite(end) || typeof show.Title !== 'string') continue;
      const numbering = typeof show.EpisodeNumber === 'string' ? /S(\d+)E(\d+)/i.exec(show.EpisodeNumber) : null;
      const filters = Array.isArray(show.Filter) ? (show.Filter as string[]) : [];
      programs.push({
        channel: number,
        start,
        end,
        title: show.Title,
        subtitle: typeof show.EpisodeTitle === 'string' ? show.EpisodeTitle : null,
        description: typeof show.Synopsis === 'string' ? show.Synopsis : null,
        category: filters[0] ?? null,
        season: numbering ? Number(numbering[1]) : null,
        episode: numbering ? Number(numbering[2]) : null,
        // A first airing within the last two weeks counts as new.
        isNew: typeof show.OriginalAirdate === 'number' && Math.abs(show.OriginalAirdate * 1000 - start) < 14 * 86_400_000,
      });
    }
  }
  return { programs, logos };
}

export { MAX_GUIDE_BYTES };
