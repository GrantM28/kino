/**
 * The player's "Playback stats" panel: how the title is being played (the
 * original file, or converted and why), what the file is, and whether the
 * connection keeps up. The last part is measured from how fast the browser's
 * buffer fills: loading slower than the video plays is what makes it stop to
 * buffer, whatever the network's own speed is.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type Hls from 'hls.js';
import { api, type MediaInfo, type PlaybackInfo } from '../api';
import { Icon } from './Icon';

/** How often the numbers refresh, and how many samples the loading rate averages over. */
const TICK_MS = 1000;
const WINDOW = 5;
/** Past this many seconds ahead the browser stops loading on purpose, so a slow rate means nothing. */
const FULL_BUFFER_SECONDS = 30;
/** Only with less than this left ahead, while playing, is a slow rate about to cause buffering. */
const LOW_BUFFER_SECONDS = 10;

interface Sample {
  at: number;
  end: number;
}

interface Live {
  ahead: number;
  /** Seconds of video loaded per second, or null while there is too little to tell. */
  rate: number | null;
  /** hls.js's own estimate of the connection, in bits per second. */
  bandwidth: number | null;
  width: number;
  height: number;
  dropped: number;
  frames: number;
  speed: number;
  /** Everything to the end of the video is loaded. */
  complete: boolean;
  playing: boolean;
}

function bufferedEnd(element: HTMLVideoElement): number {
  const ranges = element.buffered;
  for (let index = 0; index < ranges.length; index++) {
    if (ranges.start(index) <= element.currentTime + 0.5 && ranges.end(index) >= element.currentTime) return ranges.end(index);
  }
  return element.currentTime;
}

function megabits(bits: number): string {
  return bits >= 10_000_000 ? `${Math.round(bits / 1_000_000)} Mbps` : `${(bits / 1_000_000).toFixed(1)} Mbps`;
}

function playbackMode(playback: PlaybackInfo | null): string {
  if (!playback) return 'Starting…';
  if (playback.mode === 'direct') return 'Direct play: the original file';
  if (playback.videoCopied) return 'Remuxing: original video, new container or audio';
  return `Converting${playback.height ? ` to ${playback.height}p` : ''}`;
}

export function PlaybackStats({ itemId, video, hls, playback, onClose }: {
  itemId: number;
  video: RefObject<HTMLVideoElement | null>;
  hls: RefObject<Hls | null>;
  playback: PlaybackInfo | null;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const samples = useRef<Sample[]>([]);

  useEffect(() => {
    api.mediaInfo(itemId).then(setInfo, () => setInfo(null));
  }, [itemId]);

  // A new stream starts a new measurement.
  useEffect(() => {
    samples.current = [];
  }, [playback]);

  useEffect(() => {
    const tick = () => {
      const element = video.current;
      if (!element) return;
      const end = bufferedEnd(element);
      const list = samples.current;
      list.push({ at: performance.now(), end });
      if (list.length > WINDOW + 1) list.shift();
      const first = list[0]!;
      const elapsed = (performance.now() - first.at) / 1000;
      const ahead = Math.max(0, end - element.currentTime);
      const quality = element.getVideoPlaybackQuality?.();
      setLive({
        ahead,
        rate: list.length > 2 && elapsed > 0 ? Math.max(0, (end - first.end) / elapsed) : null,
        bandwidth: hls.current && Number.isFinite(hls.current.bandwidthEstimate) ? hls.current.bandwidthEstimate : null,
        width: element.videoWidth,
        height: element.videoHeight,
        dropped: quality?.droppedVideoFrames ?? 0,
        frames: quality?.totalVideoFrames ?? 0,
        speed: element.playbackRate,
        complete: Number.isFinite(element.duration) && element.duration > 0 && end >= element.duration - 0.5,
        playing: !element.paused,
      });
    };
    tick();
    const timer = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(timer);
  }, [video, hls]);

  const source = info?.video;
  const audio = info?.audio.find(track => track.isDefault) ?? info?.audio[0];
  const full = live ? live.ahead >= FULL_BUFFER_SECONDS || live.complete : false;
  // The connection's speed: hls.js measures it; for the original file it follows from the rate and the file's bitrate.
  const network = live?.bandwidth ?? (live?.rate != null && !full && playback?.mode === 'direct' && info?.bitrate ? live.rate * info.bitrate : null);
  // Judged only while playing on a short buffer: paused, or well ahead, the browser may simply be waiting.
  const keepingUp = live?.rate == null || full ? null : live.rate >= live.speed * 1.1 ? true : live.playing && live.ahead < LOW_BUFFER_SECONDS ? false : null;

  return (
    <div className="playback-stats" role="dialog" aria-label="Playback stats">
      <div className="playback-stats-head">
        <strong>Playback stats</strong>
        <button className="icon-button" onClick={onClose} aria-label="Close playback stats"><Icon name="close" size={16} /></button>
      </div>
      <dl>
        <dt>Playing</dt>
        <dd>{playbackMode(playback)}</dd>
        {playback?.mode === 'hls' && playback.reasons.length > 0 && (
          <>
            <dt>Why</dt>
            <dd>{playback.reasons.join('; ')}</dd>
          </>
        )}
        <dt>File</dt>
        <dd>
          {info ? [info.container?.toUpperCase(), source && `${source.codec.toUpperCase()} ${source.width}×${source.height}${source.hdr ? ' HDR' : ''}`, audio && `${audio.codec.toUpperCase()} ${audio.channels}ch`].filter(Boolean).join(' · ') || 'Unknown' : '…'}
        </dd>
        {info?.bitrate ? (
          <>
            <dt>File bitrate</dt>
            <dd>{megabits(info.bitrate)}</dd>
          </>
        ) : null}
        <dt>On screen</dt>
        <dd>{live?.width ? `${live.width}×${live.height}${live.speed !== 1 ? ` · ${live.speed}× speed` : ''}` : '…'}</dd>
        <dt>Buffered ahead</dt>
        <dd>{live ? `${Math.round(live.ahead)} s` : '…'}</dd>
        <dt>Loading speed</dt>
        <dd className={keepingUp === false ? 'bad' : keepingUp ? 'good' : undefined}>
          {!live || live.rate == null ? 'Measuring…' : live.complete ? 'All loaded' : full ? 'Buffer full, paused on purpose' : `${live.rate.toFixed(1)}× real time${keepingUp === false ? ': too slow, so it will buffer' : ''}`}
        </dd>
        {network != null && (
          <>
            <dt>Connection</dt>
            <dd>≈ {megabits(network)}</dd>
          </>
        )}
        {live && live.frames > 0 && (
          <>
            <dt>Dropped frames</dt>
            <dd>{live.dropped} of {live.frames}</dd>
          </>
        )}
      </dl>
      {keepingUp === false && <p className="playback-stats-tip">Your connection to the server can't keep up with this quality. A lower one in Quality will play without stopping.</p>}
    </div>
  );
}
