import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanPreferences, DEFAULT_PREFERENCES } from '../src/preferences.ts';

test('a row added to Kino later appears once in older saved layouts, in its natural place', () => {
  const legacy = cleanPreferences({ homeRows: ['recentMovies', 'continue', 'mylist'] });
  assert.deepEqual(legacy.homeRows, ['recentMovies', 'recentMusic', 'continue', 'newEpisodes', 'listening', 'liveNow', 'because', 'recommended', 'seasonal', 'favorites', 'mylist']);
});

test('layouts saved before the personal rows get them once, after Because you watched', () => {
  const saved = cleanPreferences({ homeRows: ['mylist', 'because', 'continue'], rowsSeen: ['continue', 'because', 'mylist', 'recentMovies', 'recentShows', 'genres'] });
  assert.deepEqual(saved.homeRows, ['mylist', 'recentMusic', 'because', 'recommended', 'seasonal', 'favorites', 'continue', 'newEpisodes', 'listening', 'liveNow']);
  assert.deepEqual(cleanPreferences({ ...saved, homeRows: ['mylist', 'continue'] }).homeRows, ['mylist', 'continue'], 'and stay off once turned off');
});

test('a row the user turns off stays off', () => {
  const current = cleanPreferences({});
  const saved = cleanPreferences({ homeRows: ['continue', 'mylist'] }, current);
  assert.deepEqual(saved.homeRows, ['continue', 'mylist']);
  assert.deepEqual(cleanPreferences({ ...saved }).homeRows, ['continue', 'mylist'], 'still off after loading it back');
});

test('new accounts get every row', () => {
  assert.deepEqual(cleanPreferences({}).homeRows, DEFAULT_PREFERENCES.homeRows);
});
