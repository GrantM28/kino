/**
 * Converting without re-encoding: when only the container or audio stops a
 * browser, the video is copied and the HLS playlist is cut at the file's own
 * key frames. The end-to-end test needs ffmpeg (CI and the Docker build).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { keyframeArgs, parseKeyframes } from '../src/keyframes.ts';
import { type ClientCapabilities, decidePlayback } from '../src/playback.ts';
import type { MediaInfo } from '../src/probe.ts';
import { buildPlaylist, copyArgs, copySeekTime, keyframeSegments } from '../src/transcode.ts';
import { startServer } from './helpers.ts';

const CHROME: ClientCapabilities = { containers: ['mp4', 'webm', 'mkv'], videoCodecs: ['h264', 'vp9', 'av1'], audioCodecs: ['aac', 'mp3', 'opus', 'flac'], tenBit: true, nativeHls: false };
const SAFARI: ClientCapabilities = { containers: ['mp4'], videoCodecs: ['h264', 'hevc'], audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'alac'], tenBit: true, nativeHls: true };

function media(overrides: Partial<MediaInfo> = {}): MediaInfo {
  return {
    container: 'matroska,webm',
    duration: 5400,
    bitrate: 6_000_000,
    video: { index: 0, codec: 'h264', profile: 'High', width: 1920, height: 1080, pixelFormat: 'yuv420p', bitDepth: 8, hdr: false },
    audio: [{ index: 1, order: 0, codec: 'aac', channels: 2, language: 'eng', title: null, isDefault: true }],
    subtitles: [],
    ...overrides,
  };
}
const auto = { quality: 'auto' as const, audio: null };

test('the video is copied when only the container or the audio needs changing', () => {
  assert.equal(decidePlayback('/m/film.mkv', media(), { ...auto, capabilities: SAFARI }).copyVideo, true, 'MKV in Safari');
  const dts = media({ audio: [{ index: 1, order: 0, codec: 'dts', channels: 6, language: null, title: null, isDefault: true }] });
  assert.equal(decidePlayback('/m/film.mkv', dts, { ...auto, capabilities: CHROME }).copyVideo, true, 'DTS audio in Chrome');
  assert.equal(decidePlayback('/m/film.mkv', media(), { ...auto, capabilities: CHROME }).mode, 'direct', 'nothing to convert');
});

test('the video is re-encoded when it is the problem or a lower quality was chosen', () => {
  const hevc = media({ video: { index: 0, codec: 'hevc', profile: 'Main', width: 1920, height: 1080, pixelFormat: 'yuv420p', bitDepth: 8, hdr: false } });
  assert.equal(decidePlayback('/m/film.mkv', hevc, { ...auto, capabilities: CHROME }).copyVideo, false, 'HEVC Chrome cannot decode');
  assert.equal(decidePlayback('/m/film.mkv', hevc, { ...auto, capabilities: SAFARI }).copyVideo, false, 'HEVC does not go into MPEG-TS segments');
  const tenBit = media({ video: { index: 0, codec: 'h264', profile: 'High 10', width: 1920, height: 1080, pixelFormat: 'yuv420p10le', bitDepth: 10, hdr: false } });
  assert.equal(decidePlayback('/m/film.mkv', tenBit, { ...auto, capabilities: SAFARI }).copyVideo, false, '10-bit H.264');
  assert.equal(decidePlayback('/m/film.mkv', media(), { capabilities: SAFARI, quality: '720p', audio: null }).copyVideo, false, 'lower quality');
});

test('key frames are read from packet flags, relative to the start of the file', () => {
  assert.deepEqual(keyframeArgs('/m/a b.mkv').slice(-2), ['-i', '/m/a b.mkv']);
  assert.ok(keyframeArgs('x').join(' ').includes('-protocol_whitelist file'));
  const lines = ['1.400000,K__', '1.441667,___', 'N/A,K__', '3.400000,K_D', '2.900000,K__', '1.400000'];
  assert.deepEqual(parseKeyframes(lines), [0, 1.5, 2]);
});

test('copied segments start on key frames, about six seconds apart', () => {
  const keyframes = [0, 2, 4, 6.5, 8, 10, 12.25, 14, 16, 18, 20, 29.5];
  assert.deepEqual(keyframeSegments(keyframes, 30), [0, 6.5, 14, 20], 'a key frame under six seconds on (12.25) is passed over');
  assert.equal(keyframeSegments([0, 25], 40), null, 'key frames too far apart to seek well');
  assert.equal(keyframeSegments([], 40), null);
  const playlist = buildPlaylist(30, 'abc', [0, 6.5, 14, 20]);
  assert.deepEqual(playlist.match(/#EXTINF:[\d.]+/g), ['#EXTINF:6.500', '#EXTINF:7.500', '#EXTINF:6.000', '#EXTINF:10.000']);
  assert.match(playlist, /#EXT-X-TARGETDURATION:10\n/);
});

test('a copying run seeks onto its key frame, keeps file times, and cuts at the later key frames', () => {
  assert.equal(copySeekTime(12.2504), 12.251, 'rounded up, never onto the key frame before');
  assert.equal(copySeekTime(0), 0);
  const { args, endSegment } = copyArgs({ file: '/m/a b.mkv', dir: '/t/s', startSegment: 1, starts: [0, 6.5, 14, 20], videoIndex: 0, audioOrder: 0 });
  const joined = args.join(' ');
  assert.equal(endSegment, 3);
  assert.ok(joined.includes('-protocol_whitelist file'));
  assert.ok(joined.includes('-ss 6.5 -i /m/a b.mkv'));
  assert.ok(joined.includes('-c:v copy'));
  assert.ok(!joined.includes('-vf'), 'no filters on copied video');
  assert.ok(joined.includes('-c:a aac'));
  assert.ok(joined.includes('-output_ts_offset 6.5'));
  assert.ok(joined.includes('-segment_times 14.000,20.000'));
  assert.ok(joined.includes('-segment_start_number 1'));
  assert.ok(!args.includes('-t'), 'runs to the end of the file');
  assert.ok(args.includes('/m/a b.mkv'));
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** Reads a downloaded segment through ffprobe's stdin, so nothing downloaded is written to disk. */
function probeSegment(bytes: Buffer): { codec: string; profile: string; firstVideo: number; keyframeFirst: boolean } {
  // One run that reads every packet, so ffprobe takes all of stdin (stopping early would break the pipe).
  const result = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-f', 'mpegts', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile:packet=pts_time,flags', '-of', 'json', '-i', 'pipe:0'], { encoding: 'utf8', input: bytes, maxBuffer: 16 << 20 }));
  const stream = result.streams[0];
  const first = result.packets[0];
  return { codec: stream.codec_name, profile: stream.profile, firstVideo: Number(first.pts_time), keyframeFirst: String(first.flags).includes('K') };
}

test('an H.264 file with audio the browser cannot play is remuxed, with the video copied', { skip: hasFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-remux-'));
  const file = path.join(library, 'Remux Test (2021).mkv');
  // Baseline-profile H.264 (Kino's encoder makes High), AC3 audio Chrome can't
  // play, and key frames at uneven times, as real encodes have.
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=21',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=21',
    '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-g', '1000', '-sc_threshold', '0',
    '-force_key_frames', '0,2.5,5,7.25,9.5,13,15.5,17,19',
    '-c:a', 'ac3', '-shortest', file,
  ]);
  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', HARDWARE_ACCELERATION: 'none', LIBRARY_ROOTS: library });
  try {
    const client = server.client();
    await client.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    await client.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: library });
    await server.app.libraries.idle();
    const item = (await client.call('GET', '/api/search?q=remux')).data[0];
    const playback = await client.call('POST', `/api/items/${item.id}/playback`, { capabilities: CHROME, quality: 'auto' });
    assert.equal(playback.data.mode, 'hls');
    assert.equal(playback.data.videoCopied, true, JSON.stringify(playback.data));

    // Segments start at the first key frame at least six seconds after the last.
    const playlist: string = (await client.call('GET', playback.data.url)).data;
    const lengths = (playlist.match(/#EXTINF:([\d.]+)/g) ?? []).map(line => Number(line.slice(8)));
    const starts = lengths.map((_, index) => lengths.slice(0, index).reduce((sum, length) => sum + length, 0));
    // Times are on the container's clock, which can sit a few milliseconds off the frames' own.
    assert.equal(starts.length, 3, playlist);
    [0, 7.25, 15.5].forEach((expected, index) => assert.ok(Math.abs(starts[index]! - expected) < 0.05, `segment ${index} starts at ${starts[index]}\n${playlist}`));

    const fetchSegment = async (index: number) => {
      const response = await fetch(`${server.base}/api/transcode/${playback.data.sessionId}/seg${index}.ts`, { headers: { cookie: client.cookie } });
      assert.equal(response.status, 200, `segment ${index}`);
      return probeSegment(Buffer.from(await response.arrayBuffer()));
    };
    // A seek first: the last segment, which restarts ffmpeg there.
    const last = await fetchSegment(2);
    const first = await fetchSegment(0);
    const middle = await fetchSegment(1);
    for (const segment of [first, middle, last]) {
      assert.equal(segment.codec, 'h264');
      assert.match(segment.profile, /Baseline/, 'the original video, not a re-encode');
      assert.ok(segment.keyframeFirst, 'each segment opens on a key frame');
    }
    // Every segment keeps its place on the playlist's timeline, seeks included.
    assert.ok(Math.abs(middle.firstVideo - first.firstVideo - 7.25) < 0.05, `segment 1 at ${middle.firstVideo - first.firstVideo}`);
    assert.ok(Math.abs(last.firstVideo - first.firstVideo - 15.5) < 0.05, `segment 2 at ${last.firstVideo - first.firstVideo}`);

    const activity = await client.call('GET', '/api/admin/activity');
    assert.equal(activity.data.transcoding[0].quality, 'Original (video copied)');
    await client.call('DELETE', `/api/transcode/${playback.data.sessionId}`);
  } finally {
    await server.close();
    fs.rmSync(library, { recursive: true, force: true });
  }
});
