/** Track names lead with the language and keep only title words that add something. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AudioStream, SubtitleStream } from '../src/probe.ts';
import { audioTrackName, subtitleTrackName } from '../src/tracks.ts';

const sub = (language: string | null, title: string | null, forced = false): SubtitleStream => ({ index: 3, order: 0, codec: 'subrip', language, title, forced, text: true });
const audio = (language: string | null, title: string | null, codec = 'ac3', channels = 2): AudioStream => ({ index: 1, order: 0, codec, channels, language, title, isDefault: false });

test('subtitle tracks from real files get readable names', () => {
  assert.deepEqual(subtitleTrackName(sub('eng', 'full')), { label: 'English', language: 'en', hearingImpaired: false });
  assert.deepEqual(subtitleTrackName(sub('eng', 'SDH')), { label: 'English (SDH)', language: 'en', hearingImpaired: true });
  assert.equal(subtitleTrackName(sub('eng', 'ENG')).label, 'English');
  assert.equal(subtitleTrackName(sub('eng', 'English-SRT')).label, 'English');
  assert.equal(subtitleTrackName(sub('spa', 'Latin American')).label, 'Spanish (Latin American)');
  assert.equal(subtitleTrackName(sub('fre', null, true)).label, 'French (Forced)');
  assert.equal(subtitleTrackName(sub('und', 'Commentary')).label, 'Commentary');
  assert.equal(subtitleTrackName(sub(null, null)).label, 'Track 1');
});

test('audio tracks name the language, format and channels, then anything else the title says', () => {
  assert.deepEqual(audioTrackName(audio('fre', 'AC3-2.0-VFI')), { label: 'French · Dolby Digital Stereo (VFI)', language: 'fr' });
  assert.equal(audioTrackName(audio('eng', 'AC3-2.0-VO')).label, 'English · Dolby Digital Stereo (VO)');
  assert.equal(audioTrackName(audio('eng', 'English 5.1', 'eac3', 6)).label, 'English · Dolby Digital+ 5.1');
  assert.equal(audioTrackName(audio('eng', 'Director Commentary', 'aac', 2)).label, 'English · AAC Stereo (Director Commentary)');
  assert.equal(audioTrackName(audio(null, null, 'truehd', 8)).label, 'Track 1 · TrueHD 7.1');
});
