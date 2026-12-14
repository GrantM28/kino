/** Fix match results: the likeliest first whichever source found them, one row per title. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MatchCandidate } from '../src/metadata.ts';
import { normalizeTitle, rankCandidates, titleSimilarity } from '../src/matching.ts';

const c = (source: MatchCandidate['source'], id: string, title: string, year: number | null): MatchCandidate => ({ source, sourceLabel: source.toUpperCase(), id, title, year, overview: '' });

test('titles compare without case, accents, punctuation or a leading article', () => {
  assert.equal(normalizeTitle('The Amélie: Part 1!'), 'amelie part 1');
  assert.equal(titleSimilarity('Fast & Furious', 'Fast and Furious'), 1);
  assert.ok(titleSimilarity('All American', 'All American: Homecoming') > titleSimilarity('All American', 'American Pie'));
});

test('exact title and year win over the order sources were asked in', () => {
  const ranked = rankCandidates('All American', 2018, [
    [c('tmdb', '1', 'All American Murder', 2019), c('tmdb', '2', 'All American', 2006), c('tmdb', '3', 'All American', 2018)],
    [c('tvmaze', '9', 'All American', 2018), c('tvmaze', '8', 'All American: Homecoming', 2022)],
    [c('wikidata', 'Q5', 'All American', 2018)],
  ]);
  assert.deepEqual(ranked.map(one => `${one.title} ${one.year}`), ['All American 2018', 'All American 2006', 'All American Murder 2019', 'All American: Homecoming 2022']);
  // The three sources' entries for the 2018 show are one row, picking TMDB, with the others listed.
  assert.equal(ranked[0]!.source, 'tmdb');
  assert.deepEqual(ranked[0]!.alsoOn.map(other => other.source), ['tvmaze', 'wikidata']);
});

test('without a year, a source\'s own order breaks ties between equal titles', () => {
  const ranked = rankCandidates('Dune', null, [[c('tmdb', '1', 'Dune', 2021), c('tmdb', '2', 'Dune', 1984)]]);
  assert.deepEqual(ranked.map(one => one.id), ['1', '2']);
});

test('two different titles from one source are never merged', () => {
  const ranked = rankCandidates('Heat', 1995, [[c('tmdb', '1', 'Heat', 1995), c('tmdb', '2', 'Heat', 1995)]]);
  assert.equal(ranked.length, 2);
});
