/** TV mode's remote control: spotting TV browsers, and which item the arrow keys move to. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Box, isTvBrowser, nearest } from '../../web/src/remote.ts';

const box = (left: number, top: number, width = 100, height = 150): Box => ({ left, top, right: left + width, bottom: top + height });

test('TV browsers are recognised, phones and desktops are not', () => {
  for (const agent of [
    'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7633) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.4.1 like Chrome/120.0 Safari/537.36',
    'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36',
    'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0 Safari/537.36 WebAppManager',
    'Mozilla/5.0 (Linux; Android 12; Chromecast) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 GoogleTV',
    // The Kino app for Android TV, on a box whose own user agent doesn't say TV.
    'Mozilla/5.0 (Linux; Android 11; X96 Max Build/RQ3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Safari/537.36 KinoTV/0.9.0',
  ]) assert.ok(isTvBrowser(agent), agent);
  for (const agent of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  ]) assert.ok(!isTvBrowser(agent), agent);
});

test('the arrows move along a row of posters and stop at its end', () => {
  const row = [0, 112, 224, 336].map((left, index) => ({ box: box(left, 0), value: index }));
  assert.equal(nearest(row[1]!.box, row.filter(card => card.value !== 1), 'right'), 2);
  assert.equal(nearest(row[1]!.box, row.filter(card => card.value !== 1), 'left'), 0);
  assert.equal(nearest(row[3]!.box, row.slice(0, 3), 'right'), null);
  assert.equal(nearest(row[1]!.box, row.filter(card => card.value !== 1), 'up'), null);
});

test('down goes to the item straight below, not a nearer one off to the side', () => {
  const from = box(300, 0);
  const candidates = [
    { box: box(0, 170), value: 'far left, same row below' },
    { box: box(310, 400), value: 'straight below, further down' },
    { box: box(520, 170), value: 'off to the right' },
    { box: box(290, 180), value: 'below, overlapping' },
  ];
  assert.equal(nearest(from, candidates, 'down'), 'below, overlapping');
  assert.equal(nearest(from, candidates.filter(candidate => candidate.value !== 'below, overlapping'), 'down'), 'straight below, further down');
});

test('from a wide button, down picks the first card under it, and up comes back', () => {
  const play = box(40, 0, 160, 44);
  const cards = [0, 112, 224].map((left, index) => ({ box: box(left, 100), value: index }));
  assert.equal(nearest(play, cards, 'down'), 0);
  assert.equal(nearest(cards[2]!.box, [{ box: play, value: 'play' }], 'up'), 'play');
});
