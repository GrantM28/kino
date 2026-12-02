import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanPreferences, DEFAULT_PREFERENCES } from '../src/preferences.ts';

test('a row added to Kino later appears once in older saved layouts, in its natural place', () => {
  const legacy = cleanPreferences({ homeRows: ['recentMovies', 'continue', 'mylist'] });
  assert.deepEqual(legacy.homeRows, ['recentMovies', 'continue', 'because', 'mylist']);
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
