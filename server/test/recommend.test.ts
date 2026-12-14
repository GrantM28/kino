import assert from 'node:assert/strict';
import test from 'node:test';
import type { ItemView } from '../src/catalog.ts';
import { genreTaste, recommend, seasonal, type Watched } from '../src/recommend.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 15);

function title(id: number, name: string, genres: string[], extra: Partial<ItemView> = {}): ItemView {
  return {
    id, kind: 'movie', title: name, year: 2000, overview: null, poster: null, backdrop: null, duration: null, season: null, episode: null,
    showId: null, showTitle: null, playable: null, addedAt: id, progress: null, genres, rating: 7, contentRating: null, inList: false, favorite: false, logo: null, ...extra,
  };
}

const library = [
  title(1, 'Alien', ['Horror', 'Science Fiction'], { progress: { position: 7000, duration: 7000, watched: true } }),
  title(2, 'The Thing', ['Horror', 'Science Fiction']),
  title(3, 'Hereditary', ['Horror', 'Drama']),
  title(4, 'Notting Hill', ['Romance', 'Comedy']),
  title(5, 'Event Horizon', ['Horror', 'Science Fiction'], { rating: 6.7 }),
  title(6, 'Arrival', ['Science Fiction', 'Drama']),
  title(7, 'Love Actually', ['Romance', 'Comedy']),
  title(8, 'The Conjuring', ['Horror'], { inList: true }),
  title(9, 'Sunshine', ['Science Fiction', 'Thriller']),
];

test('recommendations follow what someone watches, leaving out what they saw or saved', () => {
  const history = new Map<number, Watched>([[1, { at: NOW - DAY, done: true, plays: 1 }]]);
  const picks = recommend(library, library, history, NOW)!;
  const ids = picks.items.map(item => item.id);
  assert.ok(!ids.includes(1), 'not what they watched');
  assert.ok(!ids.includes(8), 'not what is already in My List');
  assert.ok(!ids.includes(4) && !ids.includes(7), 'nothing from genres they never watch');
  assert.deepEqual(ids.slice(0, 2).sort(), [2, 5], 'the closest fits first, in either order');
  assert.match(picks.note, /Horror|Science Fiction/);
});

test('no history, no recommendations', () => {
  assert.equal(recommend(library, library, new Map(), NOW), null);
});

test('recent and finished watching counts more than old or abandoned', () => {
  const taste = genreTaste(library, new Map<number, Watched>([
    [4, { at: NOW - 2 * 365 * DAY, done: true, plays: 1 }],
    [6, { at: NOW - DAY, done: true, plays: 1 }],
  ]), NOW);
  assert.equal(taste.get('Science Fiction'), 1);
  assert.ok((taste.get('Romance') ?? 0) < 0.2);
});

test('October brings horror, ghosts and haunted houses', () => {
  const october = [
    ...library,
    title(10, 'Ghostbusters', ['Comedy']),
    title(11, 'Paddington', ['Family'], { overview: 'A bear in London.' }),
    title(12, 'The Others', ['Mystery'], { overview: 'A woman believes her house is haunted.' }),
  ];
  const row = seasonal(october, new Date(NOW))!;
  assert.equal(row.title, 'Halloween frights');
  assert.equal(row.note, 'For October');
  const ids = row.items.map(item => item.id);
  for (const id of [1, 2, 3, 5, 8, 10, 12]) assert.ok(ids.includes(id), `includes ${id}`);
  for (const id of [4, 6, 11]) assert.ok(!ids.includes(id), `leaves out ${id}`);
});

test('December needs a holiday film, not just any family one', () => {
  const december = new Date(Date.UTC(2026, 11, 10));
  const films = [
    title(1, 'Elf', ['Comedy', 'Family']),
    title(2, 'Home Alone', ['Comedy', 'Family'], { overview: 'Left behind over Christmas, a boy defends his house.' }),
    title(3, 'The Polar Express', ['Animation'], { overview: 'On Christmas Eve, a train takes a boy to the North Pole.' }),
    title(4, 'The Santa Clause', ['Comedy']),
    title(5, 'Paddington', ['Family']),
  ];
  const row = seasonal(films, december)!;
  assert.equal(row.title, 'Holiday favorites');
  assert.deepEqual(row.items.map(item => item.id).sort(), [1, 2, 3, 4]);
  assert.equal(seasonal(films.slice(3), december), null, 'too few for a row');
});
