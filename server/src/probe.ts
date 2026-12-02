/**
 * Reads a file's container, duration, and streams with ffprobe.
 *
 * ffprobe ships inside the container image (Jellyfin's ffmpeg build). Inputs
 * are limited to the `file` protocol so a crafted playlist or concat file in a
 * library cannot make ffprobe fetch URLs or read other files. When ffprobe is
 * missing (a bare dev machine) probing returns nothing and Kino falls back to
 * direct play with whatever the browser can do.
 */
import { execFile } from 'node:child_process';

export interface VideoStream {
  index: number;
  codec: string;
  profile: string | null;
  width: number;
  height: number;
  pixelFormat: string | null;
  bitDepth: number;
  hdr: boolean;
}

export interface AudioStream {
  index: number;
  /** Position among the file's audio streams, as ffmpeg's `0:a:N` counts them. */
  order: number;
  codec: string;
  channels: number;
  language: string | null;
  title: string | null;
  isDefault: boolean;
}

export interface SubtitleStream {
  index: number;
  order: number;
  codec: string;
  language: string | null;
  title: string | null;
  forced: boolean;
  /** Text subtitles can be converted to WebVTT; picture-based ones (PGS, VobSub) cannot. */
  text: boolean;
}

export interface MediaInfo {
  container: string | null;
  duration: number | null;
  bitrate: number | null;
  video: VideoStream | null;
  audio: AudioStream[];
  subtitles: SubtitleStream[];
}

const TEXT_SUBTITLE_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);

let available: boolean | null = null;

/** Whether ffprobe has been found to run; null until the first probe. */
export function probeAvailable(): boolean | null {
  return available;
}

interface RawStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  color_transfer?: string;
  channels?: number;
  disposition?: { default?: number; forced?: number; attached_pic?: number };
  tags?: { language?: string; title?: string };
}

export function parseProbe(json: string): MediaInfo {
  const data = JSON.parse(json) as { format?: { format_name?: string; duration?: string; bit_rate?: string }; streams?: RawStream[] };
  const duration = Number(data.format?.duration);
  const bitrate = Number(data.format?.bit_rate);
  const streams = data.streams ?? [];
  const videoRaw = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const language = (stream: RawStream) => (stream.tags?.language && stream.tags.language !== 'und' ? stream.tags.language : null);
  let video: VideoStream | null = null;
  if (videoRaw) {
    const pixelFormat = videoRaw.pix_fmt ?? null;
    const bitDepth = Number(videoRaw.bits_per_raw_sample) || (pixelFormat && /p10|p12/.test(pixelFormat) ? (pixelFormat.includes('12') ? 12 : 10) : 8);
    video = {
      index: videoRaw.index,
      codec: videoRaw.codec_name ?? 'unknown',
      profile: videoRaw.profile ?? null,
      width: videoRaw.width ?? 0,
      height: videoRaw.height ?? 0,
      pixelFormat,
      bitDepth,
      hdr: ['smpte2084', 'arib-std-b67'].includes(videoRaw.color_transfer ?? ''),
    };
  }
  const audio = streams.filter(stream => stream.codec_type === 'audio').map((stream, order) => ({
    index: stream.index,
    order,
    codec: stream.codec_name ?? 'unknown',
    channels: stream.channels ?? 2,
    language: language(stream),
    title: stream.tags?.title ?? null,
    isDefault: stream.disposition?.default === 1,
  }));
  const subtitles = streams.filter(stream => stream.codec_type === 'subtitle').map((stream, order) => ({
    index: stream.index,
    order,
    codec: stream.codec_name ?? 'unknown',
    language: language(stream),
    title: stream.tags?.title ?? null,
    forced: stream.disposition?.forced === 1,
    text: TEXT_SUBTITLE_CODECS.has(stream.codec_name ?? ''),
  }));
  return {
    container: data.format?.format_name ?? null,
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    bitrate: Number.isFinite(bitrate) && bitrate > 0 ? bitrate : null,
    video,
    audio,
    subtitles,
  };
}

export async function probe(ffprobePath: string, file: string): Promise<MediaInfo | null> {
  if (available === false) return null;
  return new Promise(resolve => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration,format_name,bit_rate:stream', '-of', 'json', '-i', file],
      { timeout: 60_000, maxBuffer: 8 << 20, windowsHide: true },
      (error, stdout) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') available = false;
          resolve(null);
          return;
        }
        available = true;
        try {
          resolve(parseProbe(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}
