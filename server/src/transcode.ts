/**
 * On-the-fly conversion to HLS with the bundled ffmpeg.
 *
 * A session serves one file to one user. Its playlist is written up front:
 * the whole runtime cut into fixed {@link SEGMENT_SECONDS}-second segments,
 * which is possible because ffmpeg is told to place a key frame exactly at
 * every boundary. The player can therefore seek anywhere at once: a request
 * for a segment the running ffmpeg will reach soon waits for it, and one far
 * away restarts ffmpeg at that segment with timestamps offset to match the
 * playlist. ffmpeg is paused (SIGSTOP) once it is far enough ahead of the
 * viewer and resumed as they catch up, and a session nobody has asked
 * anything of for {@link IDLE_MS} is stopped and its files deleted.
 *
 * When the video only needs a new container (see `copyVideo` in playback.ts),
 * it is copied rather than re-encoded. Copied video can only be cut at its
 * own key frames, so such a session's playlist is built from the file's key
 * frame times instead ({@link keyframeSegments}); everything else, seeking
 * included, works the same way.
 *
 * Hardware encoding (NVIDIA NVENC, Intel Quick Sync, VA-API) is used when
 * configured, or under `auto` when a one-frame test encode succeeds on it;
 * otherwise x264 runs on the CPU.
 *
 * Security: ffmpeg is started with an argument array (never a shell), its
 * input is a path from the database, input protocols are limited to `file`,
 * and session ids are 128-bit random values checked against their owner on
 * every request.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Config, HardwareAcceleration } from './config.ts';
import { HttpError } from './http.ts';
import type { QualityLevel } from './playback.ts';
import type { MediaInfo } from './probe.ts';

export const SEGMENT_SECONDS = 6;
const IDLE_MS = 60_000;
const SEGMENT_WAIT_MS = 30_000;
// Restart rather than wait when the asked-for segment is this far past what ffmpeg has made.
const RESTART_DISTANCE = 4;
// Pause ffmpeg when this many segments ahead of the viewer, resume within RESUME_AHEAD.
const PAUSE_AHEAD = 40;
const RESUME_AHEAD = 20;
// A copied segment can't be shorter than the gap between key frames; past this, copying is not worth the poor seeking.
const MAX_COPY_SEGMENT_SECONDS = 20;
// Segments one copying ffmpeg run covers, so its command line stays short.
const COPY_SEGMENTS_PER_RUN = 1000;

export type VideoEncoder = 'libx264' | 'h264_nvenc' | 'h264_qsv' | 'h264_vaapi';

/**
 * How HDR is mapped to SDR. On the CPU: Jellyfin ffmpeg's SIMD `tonemapx`, or
 * the standard `zscale` + `tonemap` chain. On the GPU: OpenCL's
 * `tonemap_opencl` (NVIDIA, Intel and AMD with OpenCL drivers), CUDA's
 * `tonemap_cuda` (NVIDIA, in Jellyfin's ffmpeg), VA-API's
 * `tonemap_vaapi` (Intel), or Quick Sync's `vpp_qsv` tone mapping.
 */
export type ToneMapper = 'tonemapx' | 'zscale' | 'cuda' | 'opencl' | 'vaapi' | 'qsv';

const CPU_TONE_MAPPERS = ['tonemapx', 'zscale'] as const;

/** The GPU tone mappers worth trying ahead of each encoder, best first. */
export const GPU_TONE_MAPPERS: Record<VideoEncoder, ToneMapper[]> = {
  h264_vaapi: ['vaapi'],
  h264_qsv: ['qsv'],
  h264_nvenc: ['cuda', 'opencl'],
  libx264: ['opencl'],
};


export interface EncoderInfo {
  ffmpeg: boolean;
  version: string | null;
  encoder: VideoEncoder | null;
  hardware: boolean;
  /** Null when this ffmpeg has no working tone mapping; HDR then converts with washed-out color. */
  toneMapping: ToneMapper | null;
  /** Why the GPU isn't used, when Kino can tell: shown in Settings → Server. */
  gpuNote?: string | null;
}

/**
 * Explains a missing GPU when the cause is visible from inside: the render
 * device is there but this user may not open it (its group wasn't given to the
 * container), or, in Docker, there's no device at all.
 */
export function gpuNote(device: string, inDocker: boolean): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(device);
  } catch {
    // An empty /dev/dri means the host has no GPU (or no driver), which is nothing to fix here.
    return inDocker && !fs.existsSync(path.dirname(device)) ? 'The container has no GPU. Give it /dev/dri as shown in the GPU section of the README to use Intel Quick Sync or VA-API.' : null;
  }
  try {
    fs.accessSync(device, fs.constants.R_OK | fs.constants.W_OK);
    return null;
  } catch {
    return `Kino can see ${device} but isn't allowed to open it. It belongs to group ${stat.gid}: use the GPU lines from the README's compose file, or add group ${stat.gid} with group_add.`;
  }
}

/**
 * The CPU filter chain that turns HDR10 or HLG frames into SDR BT.709 8-bit
 * frames. BT.2390 (tonemapx) and Hable (tonemap) both roll highlights off
 * rather than clipping them; desaturation is off so colors keep their hue.
 */
export function toneMapFilter(mapper: 'tonemapx' | 'zscale'): string {
  return mapper === 'tonemapx'
    ? 'tonemapx=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p'
    : 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
}

/** OpenCL tone mapping, back in system memory for any encoder: frames go up as 10-bit, come down as 8-bit BT.709. */
const OPENCL_TONE_MAP = 'format=p010le,hwupload,tonemap_opencl=tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=nv12,hwdownload,format=nv12';
const OPENCL_DEVICE = ['-init_hw_device', 'opencl=ocl', '-filter_hw_device', 'ocl'];

interface Job {
  process: ChildProcess;
  startSegment: number;
  /** The last segment this run makes; it exits after it. */
  endSegment: number;
  latest: number;
  paused: boolean;
  exited: boolean;
  failed: boolean;
}

interface Session {
  id: string;
  userId: number;
  username: string;
  itemId: number;
  title: string;
  file: string;
  dir: string;
  duration: number;
  segmentCount: number;
  videoIndex: number | null;
  sourceHeight: number | null;
  hdr: boolean;
  audioOrder: number | null;
  target: QualityLevel;
  reasons: string[];
  /** Segment start times when the video is copied; null when it is re-encoded in fixed segments. */
  copyStarts: number[] | null;
  job: Job | null;
  lastAccess: number;
  lastRequested: number;
  startedAt: number;
}

export interface SessionActivity {
  id: string;
  username: string;
  itemId: number;
  title: string;
  quality: string;
  reasons: string[];
  position: number;
  startedAt: number;
  paused: boolean;
}

/**
 * The encoder-specific arguments: what goes before `-i`, and the video options
 * after it. `toneMap` maps HDR to SDR ahead of scaling: a CPU mapper works
 * ahead of every encoder; a GPU mapper is used only where startup detection
 * proved it runs with that encoder (see {@link GPU_TONE_MAPPERS}).
 */
export function encoderArgs(encoder: VideoEncoder, target: QualityLevel, renderDevice: string, sourceHeight: number | null, toneMap: ToneMapper | null = null): { input: string[]; video: string[] } {
  const height = Math.min(target.height, sourceHeight || target.height);
  const evenHeight = height - (height % 2);
  const cpu = toneMap === 'tonemapx' || toneMap === 'zscale' ? `${toneMapFilter(toneMap)},` : '';
  const opencl = toneMap === 'opencl';
  const scale = `${opencl ? `${OPENCL_TONE_MAP},` : cpu}scale=-2:${evenHeight}`;
  const bitrate = String(target.videoBitrate);
  const buffer = String(target.videoBitrate * 2);
  switch (encoder) {
    case 'h264_nvenc':
      // CUDA keeps the frames on the GPU from tone mapping through encoding.
      if (toneMap === 'cuda') {
        return {
          input: ['-init_hw_device', 'cuda=cu', '-filter_hw_device', 'cu'],
          video: ['-vf', `format=p010le,hwupload,tonemap_cuda=format=nv12:tonemap=bt2390:desat=0:peak=100:t=bt709:m=bt709:p=bt709,scale_cuda=w=-2:h=${evenHeight}`, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', buffer, '-profile:v', 'high'],
        };
      }
      return {
        input: opencl ? OPENCL_DEVICE : [],
        video: ['-vf', `${scale},format=yuv420p`, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', buffer, '-profile:v', 'high'],
      };
    case 'h264_qsv':
      return {
        input: ['-init_hw_device', `vaapi=va:${renderDevice}`, '-init_hw_device', 'qsv=qs@va', '-filter_hw_device', 'qs'],
        video: [
          '-vf',
          toneMap === 'qsv'
            ? `format=p010le,hwupload=extra_hw_frames=64,vpp_qsv=tonemap=1:format=nv12,scale_qsv=w=-1:h=${evenHeight}`
            : `${scale},format=nv12,hwupload=extra_hw_frames=64`,
          '-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', buffer, '-profile:v', 'high',
        ],
      };
    case 'h264_vaapi':
      return {
        input: ['-vaapi_device', renderDevice],
        video: [
          '-vf',
          toneMap === 'vaapi'
            ? `format=p010le,hwupload,tonemap_vaapi=format=nv12:t=bt709:m=bt709:p=bt709,scale_vaapi=w=-2:h=${evenHeight}`
            : `${scale},format=nv12,hwupload`,
          '-c:v', 'h264_vaapi', '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', buffer, '-profile:v', 'high',
        ],
      };
    default:
      return {
        input: opencl ? OPENCL_DEVICE : [],
        video: ['-vf', `${scale},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', bitrate, '-bufsize', buffer, '-profile:v', 'high', '-threads', '0'],
      };
  }
}

/** The complete ffmpeg command line for one run of a session, starting at `startSegment`. */
export function ffmpegArgs(options: {
  encoder: VideoEncoder;
  renderDevice: string;
  file: string;
  dir: string;
  startSegment: number;
  videoIndex: number | null;
  audioOrder: number | null;
  target: QualityLevel;
  sourceHeight: number | null;
  toneMap?: ToneMapper | null;
}): string[] {
  const start = options.startSegment * SEGMENT_SECONDS;
  const { input, video } = encoderArgs(options.encoder, options.target, options.renderDevice, options.sourceHeight, options.toneMap ?? null);
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', ...input];
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', options.file);
  if (options.videoIndex !== null) args.push('-map', `0:${options.videoIndex}`, ...video, '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`);
  else args.push('-vn');
  if (options.audioOrder !== null) args.push('-map', `0:a:${options.audioOrder}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k');
  else args.push('-an');
  args.push(
    '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '2048',
    '-output_ts_offset', String(start),
    '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_list_size', '0', '-hls_segment_type', 'mpegts',
    '-hls_flags', 'temp_file+independent_segments', '-start_number', String(options.startSegment),
    '-hls_segment_filename', path.join(options.dir, 'seg%d.ts'),
    path.join(options.dir, 'ffmpeg.m3u8'),
  );
  return args;
}

/**
 * Segment start times for copied video: each segment runs from a key frame to
 * the first key frame at least {@link SEGMENT_SECONDS} later. Null when the
 * key frames are too far apart for seeking to work well.
 */
export function keyframeSegments(keyframes: number[], duration: number): number[] | null {
  if (!keyframes.length || !(duration > 0)) return null;
  const starts = [0];
  let next = SEGMENT_SECONDS;
  for (const time of keyframes) {
    // A tiny last segment is merged into the one before it.
    if (time >= next && time < duration - 1) {
      starts.push(time);
      next = time + SEGMENT_SECONDS;
    }
  }
  for (let index = 0; index < starts.length; index++) {
    if ((starts[index + 1] ?? duration) - starts[index]! > MAX_COPY_SEGMENT_SECONDS) return null;
  }
  return starts;
}

/** Where a copying ffmpeg seeks to land on a segment's key frame: the time rounded up to a millisecond, so never the key frame before. */
export function copySeekTime(start: number): number {
  return start > 0 ? Math.ceil(start * 1000) / 1000 : 0;
}

/** The ffmpeg command line for one run of a copying session: video copied, audio converted, cut at the given key frames. */
export function copyArgs(options: { file: string; dir: string; startSegment: number; starts: number[]; videoIndex: number | null; audioOrder: number | null }): { args: string[]; endSegment: number } {
  const { starts, startSegment } = options;
  const endSegment = Math.min(starts.length - 1, startSegment + COPY_SEGMENTS_PER_RUN - 1);
  const seek = copySeekTime(starts[startSegment]!);
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file'];
  if (seek > 0) args.push('-ss', String(seek));
  args.push('-i', options.file);
  if (options.videoIndex !== null) args.push('-map', `0:${options.videoIndex}`, '-c:v', 'copy');
  else args.push('-vn');
  if (options.audioOrder !== null) args.push('-map', `0:a:${options.audioOrder}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k');
  else args.push('-an');
  args.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '2048');
  // A run that stops before the end of the file stops at the next run's first key frame.
  if (endSegment < starts.length - 1) args.push('-t', (starts[endSegment + 1]! - seek).toFixed(3));
  // With the offset equal to the seek, every packet keeps its time in the file, which is the playlist's time.
  args.push('-output_ts_offset', String(seek));
  const cuts = starts.slice(startSegment + 1, endSegment + 1);
  args.push('-f', 'segment', '-segment_format', 'mpegts', '-segment_start_number', String(startSegment), '-reset_timestamps', '0');
  if (cuts.length) args.push('-segment_times', cuts.map(time => time.toFixed(3)).join(','), '-segment_time_delta', '0.05');
  else args.push('-segment_time', '100000');
  args.push(path.join(options.dir, 'seg%d.ts'));
  return { args, endSegment };
}

/** The VOD playlist listing every segment of the runtime: fixed-length ones, or the given start times for copied video. */
export function buildPlaylist(duration: number, sessionId: string, starts: number[] | null = null): string {
  const count = starts ? starts.length : Math.max(1, Math.ceil(duration / SEGMENT_SECONDS));
  const lengths: number[] = [];
  for (let index = 0; index < count; index++) {
    const start = starts ? starts[index]! : index * SEGMENT_SECONDS;
    const end = starts ? (starts[index + 1] ?? duration) : Math.min((index + 1) * SEGMENT_SECONDS, duration);
    lengths.push(Math.max(end - start, 0.1));
  }
  const target = starts ? Math.ceil(Math.max(...lengths)) : SEGMENT_SECONDS;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${target}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS'];
  lengths.forEach((length, index) => lines.push(`#EXTINF:${length.toFixed(3)},`, `/api/transcode/${sessionId}/seg${index}.ts`));
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

function run(file: string, args: string[], timeout: number): Promise<{ ok: boolean; stdout: string }> {
  return new Promise(resolve => {
    execFile(file, args, { timeout, maxBuffer: 4 << 20, windowsHide: true }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout) }));
  });
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Clears conversions left by an earlier run, keeping the folder itself. It is
 * usually a mounted volume, and a mount point can't be removed, least of all
 * from a read-only root filesystem like the one in compose.yaml.
 */
export function emptyFolder(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(dir)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
}

export class Transcoder {
  private config: Config;
  private sessions = new Map<string, Session>();
  private info: EncoderInfo | null = null;
  private detecting: Promise<EncoderInfo> | null = null;
  private sweeper: NodeJS.Timeout;

  constructor(config: Config) {
    this.config = config;
    emptyFolder(config.transcodeDir);
    this.sweeper = setInterval(() => this.sweep(), 10_000);
    this.sweeper.unref();
  }

  /** Finds ffmpeg and the best working H.264 encoder; cached after the first call. */
  detect(): Promise<EncoderInfo> {
    if (this.info) return Promise.resolve(this.info);
    this.detecting ??= this.runDetection().then(info => (this.info = info));
    return this.detecting;
  }

  describe(): EncoderInfo | null {
    return this.info;
  }

  private async runDetection(): Promise<EncoderInfo> {
    const version = await run(this.config.ffmpegPath, ['-hide_banner', '-version'], 10_000);
    if (!version.ok) return { ffmpeg: false, version: null, encoder: null, hardware: false, toneMapping: null };
    const versionLine = version.stdout.split('\n')[0]?.replace(/^ffmpeg version\s*/, '').split(' ')[0] ?? null;
    const encoders = (await run(this.config.ffmpegPath, ['-hide_banner', '-encoders'], 10_000)).stdout;
    const wanted: HardwareAcceleration = this.config.hardwareAcceleration;
    const candidates: VideoEncoder[] = wanted === 'nvenc' ? ['h264_nvenc'] : wanted === 'qsv' ? ['h264_qsv'] : wanted === 'vaapi' ? ['h264_vaapi'] : wanted === 'auto' ? ['h264_nvenc', 'h264_qsv', 'h264_vaapi'] : [];
    for (const encoder of candidates) {
      if (!encoders.includes(encoder)) continue;
      const { input, video } = encoderArgs(encoder, { height: 144, videoBitrate: 500_000 }, this.config.renderDevice, 144);
      const test = await run(this.config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', ...input, '-f', 'lavfi', '-i', 'color=c=black:s=256x144:d=0.2', ...video, '-frames:v', '1', '-f', 'null', '-'], 20_000);
      if (test.ok) {
        console.log(`[transcode] Using hardware encoder ${encoder}.`);
        return { ffmpeg: true, version: versionLine, encoder, hardware: true, toneMapping: await this.detectToneMapping(encoder) };
      }
      if (wanted !== 'auto') console.warn(`[transcode] ${encoder} was requested but a test encode failed; using the CPU (x264) instead.`);
    }
    const note = wanted === 'none' || wanted === 'nvenc' ? null : gpuNote(this.config.renderDevice, fs.existsSync('/.dockerenv'));
    if (note) console.warn(`[transcode] ${note}`);
    return { ffmpeg: true, version: versionLine, encoder: encoders.includes('libx264') ? 'libx264' : null, hardware: false, toneMapping: await this.detectToneMapping(encoders.includes('libx264') ? 'libx264' : null), gpuNote: note };
  }

  /**
   * The first tone mapper that converts a one-frame HDR10 test picture
   * without error: a GPU one first (unless HARDWARE_TONE_MAPPING=false), run
   * through the whole encoder chain it would be used in, then the CPU ones.
   */
  private async detectToneMapping(encoder: VideoEncoder | null): Promise<ToneMapper | null> {
    const hdrFrame = 'color=c=gray:s=256x144:d=0.2,format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv';
    if (encoder && this.config.hardwareToneMapping) {
      for (const mapper of GPU_TONE_MAPPERS[encoder]) {
        const { input, video } = encoderArgs(encoder, { height: 144, videoBitrate: 500_000 }, this.config.renderDevice, 144, mapper);
        const test = await run(this.config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', ...input, '-f', 'lavfi', '-i', hdrFrame, ...video, '-frames:v', '1', '-f', 'null', '-'], 20_000);
        if (test.ok) {
          console.log(`[transcode] Tone mapping HDR on the GPU (${mapper}).`);
          return mapper;
        }
      }
    }
    for (const mapper of CPU_TONE_MAPPERS) {
      const test = await run(this.config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', hdrFrame, '-vf', toneMapFilter(mapper), '-frames:v', '1', '-f', 'null', '-'], 20_000);
      if (test.ok) return mapper;
    }
    console.warn('[transcode] This ffmpeg has no working tone mapping; converted HDR video will look washed out.');
    return null;
  }

  async start(options: {
    userId: number;
    username: string;
    itemId: number;
    title: string;
    file: string;
    info: MediaInfo;
    audioOrder: number | null;
    target: QualityLevel;
    reasons: string[];
    /** Segment start times at the file's key frames, to copy the video instead of encoding it. */
    copyStarts?: number[] | null;
  }): Promise<{ sessionId: string; playlist: string }> {
    const encoder = await this.detect();
    const copyStarts = options.copyStarts ?? null;
    if (!encoder.ffmpeg || (!encoder.encoder && !copyStarts)) throw new HttpError(503, "This file needs converting, but the server's ffmpeg isn't available.");
    if (!options.info.duration) throw new HttpError(422, "This file's length couldn't be read, so it can't be converted.");
    // One conversion per user and title: starting again replaces the old one.
    for (const session of this.sessions.values()) if (session.userId === options.userId && session.itemId === options.itemId) this.stopSession(session);
    if (this.config.maxTranscodes === 0) throw new HttpError(503, 'Video conversion is turned off on this server.');
    if (this.sessions.size >= this.config.maxTranscodes) throw new HttpError(503, `The server is already converting ${this.sessions.size} videos, its limit. Try again when one stops.`);
    const id = randomBytes(16).toString('hex');
    const dir = path.join(this.config.transcodeDir, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const session: Session = {
      id,
      userId: options.userId,
      username: options.username,
      itemId: options.itemId,
      title: options.title,
      file: options.file,
      dir,
      duration: options.info.duration,
      segmentCount: copyStarts ? copyStarts.length : Math.max(1, Math.ceil(options.info.duration / SEGMENT_SECONDS)),
      videoIndex: options.info.video?.index ?? null,
      sourceHeight: options.info.video?.height ?? null,
      hdr: options.info.video?.hdr ?? false,
      audioOrder: options.audioOrder,
      target: options.target,
      reasons: options.reasons,
      copyStarts,
      job: null,
      lastAccess: Date.now(),
      lastRequested: 0,
      startedAt: Date.now(),
    };
    this.sessions.set(id, session);
    return { sessionId: id, playlist: `/api/transcode/${id}/main.m3u8` };
  }

  private owned(sessionId: string, userId: number): Session {
    const session = /^[0-9a-f]{32}$/.test(sessionId) ? this.sessions.get(sessionId) : undefined;
    if (!session || session.userId !== userId) throw new HttpError(404, 'This playback session has ended. Start playing again.');
    session.lastAccess = Date.now();
    return session;
  }

  playlist(sessionId: string, userId: number): string {
    const session = this.owned(sessionId, userId);
    return buildPlaylist(session.duration, session.id, session.copyStarts);
  }

  /** Returns the path of a finished segment, starting or moving ffmpeg as needed and waiting for it. */
  async segment(sessionId: string, userId: number, name: string): Promise<string> {
    const session = this.owned(sessionId, userId);
    const match = /^seg(\d{1,6})\.ts$/.exec(name);
    const index = match ? Number(match[1]) : -1;
    if (index < 0 || index >= session.segmentCount) throw new HttpError(404, 'Not found.');
    session.lastRequested = index;
    const file = path.join(session.dir, `seg${index}.ts`);
    const deadline = Date.now() + SEGMENT_WAIT_MS;
    while (Date.now() < deadline) {
      if (!this.sessions.has(session.id)) throw new HttpError(404, 'This playback session has ended.');
      if (this.finished(session, index)) {
        this.throttle(session);
        return file;
      }
      const job = session.job;
      const reachable = job && !job.exited && index >= job.startSegment && index <= job.endSegment && index <= this.advance(session, job) + RESTART_DISTANCE;
      if (!reachable) {
        if (job?.failed && job.startSegment === index) throw new HttpError(500, "ffmpeg couldn't convert this part of the video.");
        this.launch(session, index);
      } else if (job.paused) this.resume(job);
      await sleep(100);
      session.lastAccess = Date.now();
    }
    throw new HttpError(504, 'Converting took too long. The server may be overloaded.');
  }

  private segmentPath(session: Session, index: number): string {
    return path.join(session.dir, `seg${index}.ts`);
  }

  /**
   * Whether a segment is complete. Encoded segments appear only when done (the
   * HLS muxer writes to a temporary name first); copied ones are written in
   * place, so one is done once the next exists or its run ended cleanly.
   */
  private finished(session: Session, index: number): boolean {
    if (!fs.existsSync(this.segmentPath(session, index))) return false;
    if (!session.copyStarts) return true;
    if (fs.existsSync(this.segmentPath(session, index + 1))) return true;
    const job = session.job;
    return !!job && job.exited && !job.failed && index >= job.startSegment && index <= job.endSegment;
  }

  /** The highest segment ffmpeg has finished, found by checking for the next files. */
  private advance(session: Session, job: Job): number {
    while (job.latest < job.endSegment && this.finished(session, job.latest + 1)) job.latest++;
    return job.latest;
  }

  private launch(session: Session, startSegment: number): void {
    if (session.job && !session.job.exited) this.kill(session.job, session);
    if (session.copyStarts) {
      const { args, endSegment } = copyArgs({ file: session.file, dir: session.dir, startSegment, starts: session.copyStarts, videoIndex: session.videoIndex, audioOrder: session.audioOrder });
      // Copied segments are written in place: clear this run's range so an older
      // file there is never mistaken for one this run has finished.
      for (const name of fs.readdirSync(session.dir)) {
        const index = Number(/^seg(\d+)\.ts$/.exec(name)?.[1] ?? -1);
        if (index >= startSegment && index <= endSegment) this.remove(this.segmentPath(session, index));
      }
      this.spawnJob(session, args, startSegment, endSegment);
      return;
    }
    const args = ffmpegArgs({
      encoder: this.info!.encoder!,
      renderDevice: this.config.renderDevice,
      file: session.file,
      dir: session.dir,
      startSegment,
      videoIndex: session.videoIndex,
      audioOrder: session.audioOrder,
      target: session.target,
      sourceHeight: session.sourceHeight,
      toneMap: session.hdr ? this.info!.toneMapping : null,
    });
    this.spawnJob(session, args, startSegment, session.segmentCount - 1);
  }

  private spawnJob(session: Session, args: string[], startSegment: number, endSegment: number): void {
    const child = spawn(this.config.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const job: Job = { process: child, startSegment, endSegment, latest: startSegment - 1, paused: false, exited: false, failed: false };
    let errors = '';
    child.stderr?.on('data', chunk => {
      if (errors.length < 4000) errors += String(chunk);
    });
    child.on('error', () => {
      job.exited = true;
      job.failed = true;
    });
    child.on('exit', (code, signal) => {
      job.exited = true;
      if (code !== 0 && signal !== 'SIGKILL' && signal !== 'SIGTERM') {
        job.failed = true;
        console.warn(`[transcode] ffmpeg stopped with code ${code} converting "${session.title}": ${errors.trim().split('\n').slice(-3).join(' | ')}`);
      }
    });
    session.job = job;
  }

  private throttle(session: Session): void {
    const job = session.job;
    if (!job || job.exited || process.platform === 'win32') return;
    const ahead = this.advance(session, job) - session.lastRequested;
    if (!job.paused && ahead > PAUSE_AHEAD) {
      job.process.kill('SIGSTOP');
      job.paused = true;
    } else if (job.paused && ahead < RESUME_AHEAD) this.resume(job);
  }

  private resume(job: Job): void {
    if (process.platform !== 'win32') job.process.kill('SIGCONT');
    job.paused = false;
  }

  private kill(job: Job, session: Session): void {
    if (job.paused) this.resume(job);
    job.process.kill('SIGKILL');
    job.exited = true;
    if (session.copyStarts) {
      // The segment it was writing is cut short; remove it so it isn't taken as done later.
      let last = Math.max(job.latest + 1, job.startSegment);
      while (last < job.endSegment && fs.existsSync(this.segmentPath(session, last + 1))) last++;
      if (last <= job.endSegment) this.remove(this.segmentPath(session, last));
    }
  }

  private remove(file: string): void {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Windows can hold a file briefly after ffmpeg is killed; it is replaced later anyway.
    }
  }

  stop(sessionId: string, userId: number): void {
    const session = this.sessions.get(sessionId);
    if (session && session.userId === userId) this.stopSession(session);
  }

  private stopSession(session: Session): void {
    if (session.job && !session.job.exited) this.kill(session.job, session);
    this.sessions.delete(session.id);
    // ffmpeg may hold files briefly after being killed (notably on Windows).
    setTimeout(() => fs.rm(session.dir, { recursive: true, force: true, maxRetries: 5 }, () => {}), 500).unref();
  }

  private sweep(): void {
    const now = Date.now();
    for (const session of this.sessions.values()) if (now - session.lastAccess > IDLE_MS) this.stopSession(session);
  }

  activity(): SessionActivity[] {
    return [...this.sessions.values()].map(session => ({
      id: session.id.slice(0, 8),
      username: session.username,
      itemId: session.itemId,
      title: session.title,
      quality: session.copyStarts ? 'Original (video copied)' : `${session.target.height}p`,
      reasons: session.reasons,
      position: session.lastRequested * SEGMENT_SECONDS,
      startedAt: session.startedAt,
      paused: session.job?.paused ?? false,
    }));
  }

  close(): void {
    clearInterval(this.sweeper);
    for (const session of [...this.sessions.values()]) this.stopSession(session);
  }
}
