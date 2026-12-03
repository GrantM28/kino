import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEpisode, parseSeasonFolder, parseTitle, sortTitle } from '../src/parse.ts';

test('a folder named Title (Year) gives the title and year', () => {
  assert.deepEqual(parseTitle('The Matrix (1999)'), { title: 'The Matrix', year: 1999 });
});

test('release names lose their quality and codec tags', () => {
  assert.deepEqual(parseTitle('Blade.Runner.2049.2017.2160p.UHD.BluRay.x265'), { title: 'Blade Runner 2049', year: 2017 });
  assert.deepEqual(parseTitle('Arrival.2016.1080p.WEB-DL'), { title: 'Arrival', year: 2016 });
});

test('a name without a year keeps its whole title', () => {
  assert.deepEqual(parseTitle('Inception'), { title: 'Inception', year: null });
});

test('a title that is itself a year is not mistaken for one', () => {
  assert.deepEqual(parseTitle('1917 (2019)'), { title: '1917', year: 2019 });
});

test('S01E02 numbering and the episode title are read from a file name', () => {
  assert.deepEqual(parseEpisode('Breaking Bad - S01E02 - Cats in the Bag.mkv'), { season: 1, episode: 2, title: 'Cats in the Bag' });
  assert.deepEqual(parseEpisode('show.s02e10.720p.hdtv.mkv'), { season: 2, episode: 10, title: null });
});

test('1x02 numbering is accepted', () => {
  assert.deepEqual(parseEpisode('Show 3x07 Title.mp4'), { season: 3, episode: 7, title: 'Title' });
});

test('a file without an episode number is not an episode', () => {
  assert.equal(parseEpisode('Behind the scenes.mp4'), null);
});

test('season folders are numbered, and Specials are season 0', () => {
  assert.equal(parseSeasonFolder('Season 02'), 2);
  assert.equal(parseSeasonFolder('S3'), 3);
  assert.equal(parseSeasonFolder('Specials'), 0);
  assert.equal(parseSeasonFolder('Extras'), null);
});

test('leading articles are ignored when sorting', () => {
  assert.equal(sortTitle('The Office'), 'office');
});

test('dots that belong to a title are kept, so searches find it', () => {
  assert.deepEqual(parseTitle('The Cabinet of Dr. Caligari (1920)'), { title: 'The Cabinet of Dr. Caligari', year: 1920 });
  assert.deepEqual(parseTitle('E.T. the Extra-Terrestrial (1982)'), { title: 'E.T. the Extra-Terrestrial', year: 1982 });
  assert.deepEqual(parseTitle('Mr. & Mrs. Smith (2005)'), { title: 'Mr. & Mrs. Smith', year: 2005 });
  assert.deepEqual(parseTitle('Movie Name 1999.1080p.BluRay'), { title: 'Movie Name', year: 1999 }, 'a dot joining release tags is still a separator');
});
