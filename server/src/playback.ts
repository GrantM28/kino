/**
 * Decides how a browser should play a file: as-is ("direct"), or converted on
 * the fly to HLS.
 *
 * The browser reports what it can decode (it tests codecs with
 * `MediaSource.isTypeSupported`), and the decision compares that with the
 * probed streams. Direct play is preferred because it costs the server
 * nothing and keeps full quality; conversion is chosen when the container,
 * video codec, bit depth, or audio codec won't play, when a lower quality was
 * asked for, or when a non-default audio track was picked (browsers can't
 * switch audio tracks in a single file).
 *
 * When only the container or the audio is the problem and the video is
 * 8-bit H.264 the browser decodes, the conversion copies the video as it is
 * and converts only the audio: no quality is lost and it costs the server
 * almost nothing.
 */
import path from 'node:path';
import type { MediaInfo } from './probe.ts';

export interface ClientCapabilities {
  containers: string[];
  videoCodecs: string[];
  audioCodecs: string[];
  /** Whether the browser decodes 10-bit HEVC/AV1/VP9 (most do only on recent hardware). */
  tenBit: boolean;
  /** Plays HLS without hls.js (Safari, iOS). */
  nativeHls: boolean;
}

export type Quality = 'auto' | 'original' | '1080p' | '720p' | '480p';

export interface QualityLevel {
  height: number;
  videoBitrate: number;
}

export const QUALITY_LEVELS: Record<Exclude<Quality, 'auto' | 'original'>, QualityLevel> = {
  '1080p': { height: 1080, videoBitrate: 8_000_000 },
  '720p': { height: 720, videoBitrate: 4_000_000 },
  '480p': { height: 480, videoBitrate: 1_500_000 },
};

export interface PlaybackRequest {
  capabilities: ClientCapabilities;
  quality: Quality;
  /** Audio stream order (`0:a:N`), or null for the file's default. */
  audio: number | null;
}

export interface PlaybackDecision {
  mode: 'direct' | 'transcode';
  /** Why conversion is needed, in words a user can read; empty for direct play. */
  reasons: string[];
  audioOrder: number | null;
  /** Target output height and video bitrate when converting. */
  target: QualityLevel | null;
  /** Converting can keep the video stream as it is (H.264 into HLS), changing only the container and audio. */
  copyVideo: boolean;
}

// ffprobe's `format_name` lists every container the demuxer covers.
const CONTAINER_FAMILIES: Record<string, string[]> = {
  mp4: ['mp4', 'mov', 'm4a', '3gp', 'mj2'],
  webm: ['webm', 'matroska'],
  mkv: ['matroska'],
};

function containerOf(file: string, info: MediaInfo): string {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.webm') return 'webm';
  if (['.mp4', '.m4v', '.mov'].includes(extension)) return 'mp4';
  if (extension === '.mkv') return 'mkv';
  const names = info.container?.split(',') ?? [];
  for (const [family, members] of Object.entries(CONTAINER_FAMILIES)) if (names.some(name => members.includes(name))) return family;
  return extension.slice(1) || 'unknown';
}

const VIDEO_CODEC_NAMES: Record<string, string> = { h264: 'h264', hevc: 'hevc', h265: 'hevc', vp9: 'vp9', av1: 'av1', vp8: 'vp8' };
const AUDIO_CODEC_NAMES: Record<string, string> = { aac: 'aac', mp3: 'mp3', opus: 'opus', vorbis: 'vorbis', flac: 'flac', ac3: 'ac3', eac3: 'eac3', alac: 'alac' };

export function defaultAudioOrder(info: MediaInfo): number | null {
  if (!info.audio.length) return null;
  return (info.audio.find(stream => stream.isDefault) ?? info.audio[0]!).order;
}

export function decidePlayback(file: string, info: MediaInfo | null, request: PlaybackRequest): PlaybackDecision {
  const caps = request.capabilities;
  if (!info) {
    // Nothing is known about the file (no ffprobe); let the browser try it.
    return { mode: 'direct', reasons: [], audioOrder: null, target: null, copyVideo: false };
  }
  const reasons: string[] = [];
  const container = containerOf(file, info);
  if (!caps.containers.includes(container)) reasons.push(`this browser can't open ${container.toUpperCase()} files`);

  const video = info.video;
  if (video) {
    const codec = VIDEO_CODEC_NAMES[video.codec];
    if (!codec || !caps.videoCodecs.includes(codec)) reasons.push(`this browser can't decode ${video.codec.toUpperCase()} video`);
    else if (video.bitDepth > 8 && (codec === 'h264' || !caps.tenBit)) reasons.push('this browser can\'t decode 10-bit video');
  }

  const defaultOrder = defaultAudioOrder(info);
  const audioOrder = request.audio !== null && info.audio.some(stream => stream.order === request.audio) ? request.audio : defaultOrder;
  const audio = info.audio.find(stream => stream.order === audioOrder);
  if (audio) {
    const codec = AUDIO_CODEC_NAMES[audio.codec];
    if (!codec || !caps.audioCodecs.includes(codec)) reasons.push(`this browser can't play ${audio.codec.toUpperCase()} audio`);
  }
  if (audioOrder !== defaultOrder) reasons.push('a different audio track was chosen');

  let target: QualityLevel | null = null;
  const sourceHeight = video?.height ?? 1080;
  if (request.quality !== 'auto' && request.quality !== 'original') {
    const level = QUALITY_LEVELS[request.quality];
    const sourceBitrate = info.bitrate ?? Infinity;
    if (sourceHeight > level.height || sourceBitrate > level.videoBitrate * 1.5) {
      reasons.push(`${request.quality} quality was chosen`);
      target = level;
    }
  }
  // A lower quality needs re-encoding; so does anything but 8-bit SDR H.264, the
  // one codec every browser plays from HLS's MPEG-TS segments.
  const copyVideo = !!video && reasons.length > 0 && !target && VIDEO_CODEC_NAMES[video.codec] === 'h264' && video.bitDepth <= 8 && !video.hdr && caps.videoCodecs.includes('h264');
  if (reasons.length && !target) {
    // Convert at the source's size, with a bitrate generous enough to look like it.
    const height = Math.min(sourceHeight || 1080, 2160);
    target = { height, videoBitrate: height > 1080 ? 20_000_000 : height > 720 ? 10_000_000 : height > 480 ? 5_000_000 : 2_500_000 };
  }
  return { mode: reasons.length ? 'transcode' : 'direct', reasons, audioOrder, target, copyVideo };
}

/** Reads and sanitizes capabilities a browser sent; unknown values are dropped. */
export function cleanCapabilities(input: unknown): ClientCapabilities {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const list = (key: string, allowed: string[]) => (Array.isArray(value[key]) ? (value[key] as unknown[]).filter((entry): entry is string => typeof entry === 'string' && allowed.includes(entry)) : []);
  return {
    containers: list('containers', ['mp4', 'webm', 'mkv']),
    videoCodecs: list('videoCodecs', ['h264', 'hevc', 'vp8', 'vp9', 'av1']),
    audioCodecs: list('audioCodecs', ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'eac3', 'alac']),
    tenBit: value.tenBit === true,
    nativeHls: value.nativeHls === true,
  };
}
