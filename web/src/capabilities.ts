/**
 * What this browser can play, measured with `MediaSource.isTypeSupported`
 * (what hls.js and adaptive players rely on) and `canPlayType`, and sent to
 * the server so it can choose direct play or conversion.
 */
import type { Capabilities } from './api';

let cached: Capabilities | null = null;

function supports(type: string): boolean {
  const video = document.createElement('video');
  const viaMse = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type);
  return viaMse || video.canPlayType(type) === 'probably';
}

export function detectCapabilities(): Capabilities {
  if (cached) return cached;
  const video = document.createElement('video');
  const ua = navigator.userAgent;
  const chromium = /Chrome|Chromium|Edg\//.test(ua) && !/OPR\/|SamsungBrowser/.test(ua);
  const videoCodecs: string[] = [];
  if (supports('video/mp4; codecs="avc1.640028"')) videoCodecs.push('h264');
  if (supports('video/mp4; codecs="hvc1.1.6.L120.90"') || supports('video/mp4; codecs="hev1.1.6.L120.90"')) videoCodecs.push('hevc');
  if (supports('video/webm; codecs="vp8"')) videoCodecs.push('vp8');
  if (supports('video/webm; codecs="vp9"') || supports('video/mp4; codecs="vp09.00.10.08"')) videoCodecs.push('vp9');
  if (supports('video/mp4; codecs="av01.0.08M.08"')) videoCodecs.push('av1');
  const audioCodecs: string[] = [];
  if (supports('audio/mp4; codecs="mp4a.40.2"')) audioCodecs.push('aac');
  if (supports('audio/mpeg') || video.canPlayType('audio/mpeg') !== '') audioCodecs.push('mp3');
  if (supports('audio/webm; codecs="opus"')) audioCodecs.push('opus');
  if (supports('audio/webm; codecs="vorbis"')) audioCodecs.push('vorbis');
  if (supports('audio/flac') || supports('audio/mp4; codecs="flac"')) audioCodecs.push('flac');
  if (supports('audio/mp4; codecs="ac-3"')) audioCodecs.push('ac3');
  if (supports('audio/mp4; codecs="ec-3"')) audioCodecs.push('eac3');
  const containers = ['mp4'];
  if (supports('video/webm; codecs="vp9"') || supports('video/webm; codecs="vp8"')) containers.push('webm');
  // Chromium plays Matroska through its WebM demuxer though it does not advertise it.
  if (chromium || video.canPlayType('video/x-matroska') !== '') containers.push('mkv');
  cached = {
    containers,
    videoCodecs,
    audioCodecs,
    tenBit: supports('video/mp4; codecs="hvc1.2.4.L120.90"') || supports('video/webm; codecs="vp09.02.10.10"') || supports('video/mp4; codecs="av01.0.08M.10"'),
    nativeHls: video.canPlayType('application/vnd.apple.mpegurl') !== '',
  };
  return cached;
}
