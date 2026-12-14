/**
 * Names for the audio and subtitle tracks inside a video file. Track titles
 * are whatever the person who made the file typed ("full", "ENG",
 * "AC3-2.0-VFI", "English-SRT"), so the name leads with the language and
 * keeps only the words of the title that say something more.
 */
import type { AudioStream, SubtitleStream } from './probe.ts';
import { normalizeLanguage } from './subtitles.ts';

const names = new Intl.DisplayNames(['en'], { type: 'language' });

/** Words that only repeat the language, format or channel layout, or say nothing. */
const FILLER = /^(?:full|default|sub|subs|subtitles?|srt|subrip|ass|ssa|pgs|vobsub|text|stereo|mono|surround|aac|ac-?3|e-?ac-?3|eac3|dd|dd\+|ddp|dts(?:-?hd)?(?:-?ma)?|truehd|atmos|flac|opus|mp3|pcm|lpcm|\d(?:\.\d)?(?:ch)?|\d\.\d|track|audio|\d+)$/i;
const HEARING_IMPAIRED = /^(?:sdh|cc|hi|hoh)$/i;

/** A track's language as a code Kino knows and an English name, from ffprobe's tag (`eng`, `fre`, `pt-BR`). */
export function trackLanguage(tag: string | null): { code: string | null; name: string | null } {
  if (!tag || /^(und|unk|mis|zxx)$/i.test(tag)) return { code: null, name: null };
  const code = normalizeLanguage(tag);
  return { code, name: code ? names.of(code) ?? null : null };
}

/** The words of a track title that add something to its language: `AC3-2.0-VFI` → `VFI`, `English (SDH)` → `SDH`. */
function extraWords(title: string | null, language: string | null): { words: string[]; hearingImpaired: boolean } {
  let hearingImpaired = false;
  const words = (title ?? '')
    .split(/[\s\-_.()[\]/,|]+/)
    .filter(Boolean)
    .filter(word => {
      if (HEARING_IMPAIRED.test(word)) {
        hearingImpaired = true;
        return false;
      }
      if (FILLER.test(word)) return false;
      // The language again, as a code or a name.
      const said = normalizeLanguage(word);
      return !(said && language && said.split('-')[0] === language.split('-')[0]);
    });
  return { words, hearingImpaired };
}

export function subtitleTrackName(stream: SubtitleStream): { label: string; language: string | null; hearingImpaired: boolean } {
  const { code, name } = trackLanguage(stream.language);
  const { words, hearingImpaired } = extraWords(stream.title, code);
  const extras = [hearingImpaired ? 'SDH' : '', stream.forced ? 'Forced' : '', words.join(' ')].filter(Boolean);
  const base = name ?? (words.length ? '' : `Track ${stream.order + 1}`);
  const label = base ? (extras.length ? `${base} (${extras.join(', ')})` : base) : extras.join(', ');
  return { label, language: code ?? stream.language, hearingImpaired };
}

const CODECS: Record<string, string> = { ac3: 'Dolby Digital', eac3: 'Dolby Digital+', truehd: 'TrueHD', dts: 'DTS', aac: 'AAC', flac: 'FLAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis' };

function channelName(channels: number): string {
  if (channels === 1) return 'Mono';
  if (channels === 2) return 'Stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return `${channels} ch`;
}

export function audioTrackName(stream: AudioStream): { label: string; language: string | null } {
  const { code, name } = trackLanguage(stream.language);
  const { words } = extraWords(stream.title, code);
  const format = [CODECS[stream.codec] ?? stream.codec.toUpperCase(), stream.channels ? channelName(stream.channels) : ''].filter(Boolean).join(' ');
  const label = [name ?? `Track ${stream.order + 1}`, format].join(' · ') + (words.length ? ` (${words.join(' ')})` : '');
  return { label, language: code };
}
