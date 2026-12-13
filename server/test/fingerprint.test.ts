/**
 * Finding the audio two episodes share, on synthetic music: a theme of random
 * chords placed at different points in two "episodes" whose other audio
 * differs. No ffmpeg needed.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprint, fingerprintFromBuffer, fingerprintToBuffer, longestSharedRun } from '../src/fingerprint.ts';
import { music, reencode, silence, toPcm } from './audio.ts';


const theme = music(40, 1);

test('the theme two episodes share is found where it plays in each', () => {
  // Episode B's theme starts 12.03 s in: not on a frame boundary.
  const a = fingerprint(toPcm(music(45, 2), theme, music(90, 3)));
  const b = fingerprint(toPcm(music(12.03, 4), reencode(theme, 5), music(80, 6)));
  const run = longestSharedRun(a, b, 10, 200);
  assert.ok(run, 'found a shared run');
  assert.ok(Math.abs(run.a.start - 45) < 1, `a starts at ${run.a.start}`);
  assert.ok(Math.abs(run.a.end - 85) < 1, `a ends at ${run.a.end}`);
  assert.ok(Math.abs(run.b.start - 12.03) < 1, `b starts at ${run.b.start}`);
  assert.ok(Math.abs(run.b.end - 52.03) < 1, `b ends at ${run.b.end}`);
});

test('unrelated audio shares nothing, and neither do two silences', () => {
  const a = fingerprint(toPcm(music(60, 7), silence(30), music(30, 8)));
  const b = fingerprint(toPcm(silence(30), music(90, 9)));
  assert.equal(longestSharedRun(a, b, 10), null);
});

test('a run shorter than the minimum or longer than the maximum is refused', () => {
  const short = music(6, 10);
  const a = fingerprint(toPcm(music(20, 11), short, music(20, 12)));
  const b = fingerprint(toPcm(music(5, 13), short, music(20, 14)));
  assert.equal(longestSharedRun(a, b, 10), null);
  assert.ok(longestSharedRun(a, b, 4));
  // Two copies of one episode share all of it: no intro is that long.
  const episode = toPcm(music(120, 15));
  assert.equal(longestSharedRun(fingerprint(episode), fingerprint(episode), 10, 100), null);
});

test('fingerprints survive storage', () => {
  const hashes = fingerprint(toPcm(music(5, 16)));
  assert.deepEqual(fingerprintFromBuffer(new Uint8Array(fingerprintToBuffer(hashes))), hashes);
});
