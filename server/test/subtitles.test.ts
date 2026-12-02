import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeText, parseSidecar, srtToVtt } from '../src/subtitles.ts';

test('a sidecar named after its video gives its language and flags', () => {
  assert.deepEqual(parseSidecar('Movie (2010)', 'Movie (2010).en.srt'), { language: 'en', label: 'English', forced: false, hearingImpaired: false });
  assert.deepEqual(parseSidecar('Movie (2010)', 'Movie (2010).spa.forced.srt'), { language: 'es', label: 'Spanish (Forced)', forced: true, hearingImpaired: false });
  assert.deepEqual(parseSidecar('Movie (2010)', 'Movie (2010).English.SDH.vtt'), { language: 'en', label: 'English (SDH)', forced: false, hearingImpaired: true });
  assert.deepEqual(parseSidecar('Movie (2010)', 'Movie (2010).pt-br.srt')?.language, 'pt-BR');
});

test('a sidecar without a language tag is still listed', () => {
  assert.equal(parseSidecar('Movie', 'Movie.srt')?.label, 'Unknown language');
});

test('Hindi is a language when it comes first, and the hearing-impaired flag after one', () => {
  assert.equal(parseSidecar('Movie', 'Movie.hi.srt')?.language, 'hi');
  assert.deepEqual(parseSidecar('Movie', 'Movie.en.hi.srt'), { language: 'en', label: 'English (SDH)', forced: false, hearingImpaired: true });
});

test("other videos' subtitles and non-subtitle files are not matched", () => {
  assert.equal(parseSidecar('Movie', 'Movie 2.en.srt'), null);
  assert.equal(parseSidecar('Movie', 'Moviegoer.srt'), null);
  assert.equal(parseSidecar('Movie', 'Movie.nfo'), null);
});

test('SRT becomes WebVTT with dotted timestamps and no cue numbers', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n2\r\n0:00:03,000 --> 0:00:04,000\r\n{\\an8}Top line\r\nSecond line\r\n';
  assert.equal(srtToVtt(decodeText(new TextEncoder().encode(srt))), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello\n\n00:00:03.000 --> 00:00:04.000\nTop line\nSecond line\n');
});

test('subtitles that are not UTF-8 are read as Windows-1252', () => {
  assert.equal(decodeText(new Uint8Array([0x43, 0x61, 0x66, 0xe9])), 'Café');
});
