import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type ClientCapabilities, cleanCapabilities, decidePlayback } from '../src/playback.ts';
import { type MediaInfo, parseProbe, probe } from '../src/probe.ts';
import { buildPlaylist, ffmpegArgs, GPU_TONE_MAPPERS, SEGMENT_SECONDS, toneMapFilter } from '../src/transcode.ts';
import { tileHeight, trickplayArgs } from '../src/trickplay.ts';
import { frameArgs } from '../src/frames.ts';
import { startServer } from './helpers.ts';

const CHROME: ClientCapabilities = { containers: ['mp4', 'webm', 'mkv'], videoCodecs: ['h264', 'vp9', 'av1'], audioCodecs: ['aac', 'mp3', 'opus', 'flac'], tenBit: true, nativeHls: false };
const SAFARI: ClientCapabilities = { containers: ['mp4'], videoCodecs: ['h264', 'hevc'], audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'alac'], tenBit: true, nativeHls: true };

function media(overrides: Partial<MediaInfo> = {}): MediaInfo {
  return {
    container: 'matroska,webm',
    duration: 5400,
    bitrate: 6_000_000,
    video: { index: 0, codec: 'h264', profile: 'High', width: 1920, height: 1080, pixelFormat: 'yuv420p', bitDepth: 8, hdr: false },
    audio: [
      { index: 1, order: 0, codec: 'aac', channels: 2, language: 'eng', title: null, isDefault: true },
      { index: 2, order: 1, codec: 'ac3', channels: 6, language: 'spa', title: 'Spanish', isDefault: false },
    ],
    subtitles: [],
    ...overrides,
  };
}

test('an H.264/AAC MKV plays directly in Chrome but converts for Safari', () => {
  const request = { quality: 'auto' as const, audio: null };
  assert.equal(decidePlayback('/m/film.mkv', media(), { ...request, capabilities: CHROME }).mode, 'direct');
  const safari = decidePlayback('/m/film.mkv', media(), { ...request, capabilities: SAFARI });
  assert.equal(safari.mode, 'transcode');
  assert.deepEqual(safari.reasons, ["this browser can't open MKV files"]);
  assert.equal(safari.target?.height, 1080);
});

test('unsupported video or audio codecs convert, with the reason', () => {
  const hevc = media({ video: { index: 0, codec: 'hevc', profile: 'Main 10', width: 3840, height: 2160, pixelFormat: 'yuv420p10le', bitDepth: 10, hdr: true } });
  const decision = decidePlayback('/m/film.mkv', hevc, { capabilities: CHROME, quality: 'auto', audio: null });
  assert.equal(decision.mode, 'transcode');
  assert.match(decision.reasons[0]!, /HEVC/);
  assert.equal(decision.target?.height, 2160);
  const dts = media({ audio: [{ index: 1, order: 0, codec: 'dts', channels: 6, language: null, title: null, isDefault: true }] });
  assert.match(decidePlayback('/m/a.mp4', dts, { capabilities: CHROME, quality: 'auto', audio: null }).reasons.join(), /DTS audio/);
});

test('choosing another audio track or a lower quality converts', () => {
  const second = decidePlayback('/m/a.mp4', media({ container: 'mov,mp4,m4a' }), { capabilities: SAFARI, quality: 'auto', audio: 1 });
  assert.equal(second.mode, 'transcode');
  assert.equal(second.audioOrder, 1);
  const lower = decidePlayback('/m/a.mp4', media({ container: 'mov,mp4,m4a' }), { capabilities: CHROME, quality: '720p', audio: null });
  assert.equal(lower.mode, 'transcode');
  assert.deepEqual(lower.target, { height: 720, videoBitrate: 4_000_000 });
  // Already small enough: no point converting.
  const small = media({ container: 'mov,mp4,m4a', bitrate: 1_000_000, video: { index: 0, codec: 'h264', profile: null, width: 640, height: 360, pixelFormat: 'yuv420p', bitDepth: 8, hdr: false } });
  assert.equal(decidePlayback('/m/a.mp4', small, { capabilities: CHROME, quality: '720p', audio: null }).mode, 'direct');
});

test('without probe information the browser is left to try the file', () => {
  assert.equal(decidePlayback('/m/a.avi', null, { capabilities: CHROME, quality: 'auto', audio: null }).mode, 'direct');
});

test('capabilities from the browser are filtered to known values', () => {
  assert.deepEqual(cleanCapabilities({ containers: ['mp4', '../etc'], videoCodecs: 'h264', audioCodecs: ['aac', 7], tenBit: 'yes' }), {
    containers: ['mp4'], videoCodecs: [], audioCodecs: ['aac'], tenBit: false, nativeHls: false,
  });
});

test('ffprobe output is read into streams', () => {
  const info = parseProbe(JSON.stringify({
    format: { format_name: 'matroska,webm', duration: '61.5', bit_rate: '2500000' },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'hevc', width: 1920, height: 800, pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084' },
      { index: 1, codec_type: 'audio', codec_name: 'eac3', channels: 6, tags: { language: 'eng' }, disposition: { default: 1 } },
      { index: 2, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng', title: 'English' } },
      { index: 3, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: { language: 'und' }, disposition: { forced: 1 } },
      { index: 4, codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
    ],
  }));
  assert.equal(info.duration, 61.5);
  assert.deepEqual(info.video, { index: 0, codec: 'hevc', profile: null, width: 1920, height: 800, pixelFormat: 'yuv420p10le', bitDepth: 10, hdr: true });
  assert.equal(info.audio[0]!.isDefault, true);
  assert.deepEqual(info.subtitles.map(s => [s.order, s.text, s.language, s.forced]), [[0, true, 'eng', false], [1, false, null, true]]);
});

test('the playlist covers the runtime in fixed segments', () => {
  const playlist = buildPlaylist(14, 'abc');
  assert.match(playlist, /#EXT-X-PLAYLIST-TYPE:VOD/);
  assert.deepEqual(playlist.match(/#EXTINF:[\d.]+/g), ['#EXTINF:6.000', '#EXTINF:6.000', '#EXTINF:2.000']);
  assert.match(playlist, /\/api\/transcode\/abc\/seg2\.ts\n#EXT-X-ENDLIST/);
});

test('ffmpeg is restricted to local files, keyframes land on segment boundaries, and timestamps match the playlist', () => {
  const args = ffmpegArgs({ encoder: 'libx264', renderDevice: '/dev/dri/renderD128', file: '/media/a b.mkv', dir: '/t/s', startSegment: 10, videoIndex: 0, audioOrder: 1, target: { height: 720, videoBitrate: 4_000_000 }, sourceHeight: 1080 });
  const joined = args.join(' ');
  assert.ok(joined.includes('-protocol_whitelist file'));
  assert.ok(joined.includes(`-ss ${10 * SEGMENT_SECONDS} -i /media/a b.mkv`));
  assert.ok(joined.includes(`-output_ts_offset ${10 * SEGMENT_SECONDS}`));
  assert.ok(joined.includes(`expr:gte(t,n_forced*${SEGMENT_SECONDS})`));
  assert.ok(joined.includes('-map 0:a:1'));
  assert.ok(joined.includes('scale=-2:720'));
  assert.ok(joined.includes('-start_number 10'));
  // The file name is one argument, never split or interpreted.
  assert.ok(args.includes('/media/a b.mkv'));
  const nvenc = ffmpegArgs({ encoder: 'h264_nvenc', renderDevice: '/dev/dri/renderD128', file: 'x', dir: 'd', startSegment: 0, videoIndex: 0, audioOrder: null, target: { height: 1080, videoBitrate: 8_000_000 }, sourceHeight: 480 });
  assert.ok(nvenc.includes('h264_nvenc'));
  assert.ok(nvenc.includes('scale=-2:480,format=yuv420p'), 'never upscales');
  assert.ok(nvenc.includes('-an'));
});

// End to end with a real ffmpeg: runs in CI and the Docker build, skipped where ffmpeg is absent.
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('a file the browser cannot play is converted to HLS segments on demand', { skip: hasFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-media-'));
  const file = path.join(media, 'Clip (2020).avi');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=14', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=14', '-c:v', 'mpeg4', '-c:a', 'mp3', '-shortest', file]);
  const info = await probe('ffprobe', file);
  assert.equal(info?.video?.codec, 'mpeg4');

  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', HARDWARE_ACCELERATION: 'none', LIBRARY_ROOTS: media });
  try {
    const client = server.client();
    await client.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    await client.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: media });
    await server.app.libraries.idle();
    const item = (await client.call('GET', '/api/search?q=clip')).data[0];
    const playback = await client.call('POST', `/api/items/${item.id}/playback`, { capabilities: CHROME, quality: 'auto' });
    assert.equal(playback.data.mode, 'hls');
    const playlist = await client.call('GET', playback.data.url);
    assert.match(playlist.data, /seg2\.ts/);
    // Ask for the last segment first, as a seek would: ffmpeg starts there.
    const last = await fetch(`${server.base}/api/transcode/${playback.data.sessionId}/seg2.ts`, { headers: { cookie: client.cookie } });
    assert.equal(last.status, 200);
    assert.equal(last.headers.get('content-type'), 'video/mp2t');
    const first = await fetch(`${server.base}/api/transcode/${playback.data.sessionId}/seg0.ts`, { headers: { cookie: client.cookie } });
    assert.equal(first.status, 200);
    assert.ok((await first.arrayBuffer()).byteLength > 10_000);
    const activity = await client.call('GET', '/api/admin/activity');
    assert.equal(activity.data.transcoding.length, 1);
    assert.equal(activity.data.encoder.encoder, 'libx264');
    await client.call('DELETE', `/api/transcode/${playback.data.sessionId}`);
    assert.equal((await client.call('GET', '/api/admin/activity')).data.transcoding.length, 0);
  } finally {
    await server.close();
    fs.rmSync(media, { recursive: true, force: true });
  }
});

test('HDR sources are tone mapped to SDR before scaling, ahead of any encoder', () => {
  const base = { renderDevice: '/dev/dri/renderD128', file: 'x', dir: 'd', startSegment: 0, videoIndex: 0, audioOrder: null, target: { height: 1080, videoBitrate: 8_000_000 }, sourceHeight: 2160 };
  for (const encoder of ['libx264', 'h264_nvenc', 'h264_vaapi', 'h264_qsv'] as const) {
    const args = ffmpegArgs({ ...base, encoder, toneMap: 'tonemapx' });
    const filters = args[args.indexOf('-vf') + 1]!;
    assert.ok(filters.startsWith('tonemapx=tonemap=bt2390'), encoder);
    assert.ok(filters.indexOf('tonemapx') < filters.indexOf('scale=-2:1080'), encoder);
  }
  assert.match(toneMapFilter('zscale'), /^zscale=t=linear.*tonemap=tonemap=hable.*format=yuv420p$/);
  const sdr = ffmpegArgs({ ...base, encoder: 'libx264' });

test('HDR can be tone mapped on the GPU: OpenCL for any encoder, VA-API and Quick Sync in their own pipelines', () => {
  const base = { renderDevice: '/dev/dri/renderD128', file: 'x', dir: 'd', startSegment: 0, videoIndex: 0, audioOrder: null, target: { height: 1080, videoBitrate: 8_000_000 }, sourceHeight: 2160 };
  const filters = (args: string[]) => args[args.indexOf('-vf') + 1]!;
  for (const encoder of ['libx264', 'h264_nvenc'] as const) {
    const args = ffmpegArgs({ ...base, encoder, toneMap: 'opencl' });
    assert.deepEqual(args.slice(args.indexOf('-init_hw_device'), args.indexOf('-init_hw_device') + 4), ['-init_hw_device', 'opencl=ocl', '-filter_hw_device', 'ocl'], encoder);
    assert.match(filters(args), /^format=p010le,hwupload,tonemap_opencl=.*,hwdownload,format=nv12,scale=-2:1080,format=yuv420p$/, encoder);
    assert.ok(args.indexOf('-init_hw_device') < args.indexOf('-i'), 'the OpenCL device is set up before the input');
  }
  assert.match(filters(ffmpegArgs({ ...base, encoder: 'h264_vaapi', toneMap: 'vaapi' })), /^format=p010le,hwupload,tonemap_vaapi=format=nv12:t=bt709:m=bt709:p=bt709,scale_vaapi=w=-2:h=1080$/);
  assert.match(filters(ffmpegArgs({ ...base, encoder: 'h264_qsv', toneMap: 'qsv' })), /^format=p010le,hwupload=extra_hw_frames=64,vpp_qsv=tonemap=1:format=nv12,scale_qsv=w=-1:h=1080$/);
  assert.match(filters(ffmpegArgs({ ...base, encoder: 'h264_nvenc', toneMap: 'cuda' })), /^format=p010le,hwupload,tonemap_cuda=format=nv12:.*,scale_cuda=w=-2:h=1080$/);
  assert.deepEqual(GPU_TONE_MAPPERS.h264_nvenc, ['cuda', 'opencl']);
  assert.deepEqual(GPU_TONE_MAPPERS.h264_vaapi, ['vaapi'], 'each encoder is tried only with a GPU mapper that fits its pipeline');
  assert.ok(!filters(ffmpegArgs({ ...base, encoder: 'libx264', toneMap: null })).includes('tonemap'));
});
  assert.ok(!sdr.join(' ').includes('tonemap'), 'SDR sources are left alone');
});

const hasX265 = hasFfmpeg && (() => {
  try {
    return execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('libx265');
  } catch {
    return false;
  }
})();

test('an HDR10 file converts to SDR BT.709', { skip: hasX265 ? false : 'ffmpeg with libx265 is not installed here' }, async () => {
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-hdr-'));
  const file = path.join(media, 'Bright (2021).mkv');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=4',
    '-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', file,
  ]);
  const info = await probe('ffprobe', file);
  assert.equal(info?.video?.hdr, true);

  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', HARDWARE_ACCELERATION: 'none', LIBRARY_ROOTS: media });
  try {
    const client = server.client();
    await client.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    await client.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: media });
    await server.app.libraries.idle();
    // ffmpeg is examined in the background at startup; wait for that to finish.
    await server.app.context.transcoder.detect();
    const encoder = (await client.call('GET', '/api/admin/activity')).data.encoder;
    assert.ok(encoder.toneMapping, `this ffmpeg can tone map (${JSON.stringify(encoder)})`);
    const item = (await client.call('GET', '/api/search?q=bright')).data[0];
    const playback = await client.call('POST', `/api/items/${item.id}/playback`, { capabilities: CHROME, quality: 'auto' });
    assert.equal(playback.data.mode, 'hls');
    const segment = await fetch(`${server.base}/api/transcode/${playback.data.sessionId}/seg0.ts`, { headers: { cookie: client.cookie } });
    assert.equal(segment.status, 200);
    // Read from stdin: nothing downloaded is written to disk.
    const stream = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-f', 'mpegts', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,color_transfer,color_primaries', '-of', 'json', '-i', 'pipe:0'], { encoding: 'utf8', input: Buffer.from(await segment.arrayBuffer()) })).streams[0];
    assert.equal(stream.pix_fmt, 'yuv420p');
    assert.notEqual(stream.color_transfer, 'smpte2084', 'no longer PQ (HDR)');
  } finally {
    await server.close();
    fs.rmSync(media, { recursive: true, force: true });
  }
});

test('trickplay keeps the aspect ratio and only reads local files', () => {
  assert.equal(tileHeight(1920, 1080), 136);
  assert.equal(tileHeight(1920, 800), 100);
  assert.equal(tileHeight(undefined, undefined), 136);
  const args = trickplayArgs('/media/a b.mkv', '/data/t/sheet-%04d.jpg', 136);
  assert.ok(args.includes('/media/a b.mkv'));
  assert.ok(args.join(' ').includes('-protocol_whitelist file'));
  assert.ok(args.join(' ').includes('-skip_frame nokey'));
  assert.ok(args.includes('fps=1/10,scale=240:136,tile=10x10'));
});

test('seek-bar thumbnails are generated on first request and served as sprite sheets', { skip: hasFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-trick-'));
  const file = path.join(media, 'Short (2020).mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=25', '-c:v', 'libx264', '-g', '48', '-pix_fmt', 'yuv420p', file]);
  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', LIBRARY_ROOTS: media });
  try {
    const client = server.client();
    await client.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    await client.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: media });
    await server.app.libraries.idle();
    const item = (await client.call('GET', '/api/search?q=short')).data[0];
    assert.equal((await client.call('GET', `/api/items/${item.id}/trickplay`)).status, 202);
    await server.app.context.trickplay.idle();
    const ready = await client.call('GET', `/api/items/${item.id}/trickplay`);
    assert.equal(ready.status, 200);
    assert.deepEqual({ ...ready.data.manifest }, { interval: 10, width: 240, height: 136, columns: 10, rows: 10, sheets: 1, count: 3 });
    const sheet = await fetch(`${server.base}/api/items/${item.id}/trickplay/0.jpg`, { headers: { cookie: client.cookie } });
    assert.equal(sheet.status, 200);
    assert.equal(sheet.headers.get('content-type'), 'image/jpeg');
    assert.equal((await client.call('GET', `/api/items/${item.id}/trickplay/7.jpg`)).status, 404);
    assert.equal((await client.call('GET', `/api/items/${item.id}/trickplay/..%2Fmanifest.json`)).status, 404);
  } finally {
    await server.close();
    fs.rmSync(media, { recursive: true, force: true });
  }
});

test('frames for artwork seek by key frame and read only local files', () => {
  const args = frameArgs('/m/film.mkv', 1234.5, 1280, '/data/images/1-backdrop-frame.jpg');
  assert.ok(args.join(' ').includes('-protocol_whitelist file -ss 1234.50 -i /m/film.mkv'));
  assert.ok(args.includes('scale=1280:-2'));
});

test('titles without artwork get a detailed frame from the video, not a black one', { skip: hasFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-frames-'));
  const movies = path.join(media, 'movies');
  const shows = path.join(media, 'tv', 'Home Movies (2020)');
  fs.mkdirSync(movies, { recursive: true });
  fs.mkdirSync(shows, { recursive: true });
  // Black for the first and last thirds, a detailed test pattern in the middle.
  const make = (file: string) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=10', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=10', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=10',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0', '-c:v', 'libx264', '-g', '24', '-pix_fmt', 'yuv420p', file]);
  make(path.join(movies, 'Untitled Thing (2019).mp4'));
  make(path.join(shows, 'Home Movies - S01E01.mp4'));
  const server = await startServer({ FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe', LIBRARY_ROOTS: media });
  try {
    const client = server.client();
    await client.call('POST', '/api/setup', { username: 'owner', password: 'correct horse battery', setupCode: server.app.context.setupCode });
    await client.call('POST', '/api/libraries', { name: 'Movies', kind: 'movies', path: movies });
    await client.call('POST', '/api/libraries', { name: 'TV', kind: 'shows', path: path.dirname(shows) });
    await server.app.libraries.idle();
    const movie = (await client.call('GET', '/api/search?q=untitled')).data[0];
    assert.match(movie.backdrop, /backdrop-frame\.[0-9a-f]{12}\.jpg$/);
    const image = Buffer.from(await (await fetch(server.base + movie.backdrop, { headers: { cookie: client.cookie } })).arrayBuffer());
    const black = path.join(media, 'black.jpg');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720', '-frames:v', '1', '-q:v', '3', black]);
    assert.ok(image.length > fs.statSync(black).size * 5, 'the kept frame has far more detail than a black one');
    const show = (await client.call('GET', '/api/search?q=home')).data[0];
    const [episode] = (await client.call('GET', `/api/items/${show.id}`)).data.episodes;
    assert.match(episode.poster, /still-frame\.[0-9a-f]{12}\.jpg$/);
    assert.match(show.backdrop, /backdrop-frame\.[0-9a-f]{12}\.jpg$/);
  } finally {
    await server.close();
    fs.rmSync(media, { recursive: true, force: true });
  }
});
