/**
 * A library, movies or TV: two tabs under its name. (Music and audiobook
 * libraries have their own pages, in Music.tsx and Audiobooks.tsx.)
 * - Discover: rows like the home screen (recommended for you, trending, new
 *   releases, must watch, seasonal picks, genres...), with online rankings
 *   matched to what's in the library.
 * - All: every title in a poster grid, with sorting and an unwatched filter.
 * The tab lives in the address, so Back and shared links work.
 */
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { addedLabel, api, type Discover, type Item, type Library } from '../api';
import { PosterCard, Row, WideCard } from '../components/Cards';
import { Link, navigate, usePath } from '../router';
import { BookLibrary } from './Audiobooks';
import { MusicLibrary } from './Music';

type Tab = 'discover' | 'all';
type Sort = 'title' | 'added' | 'year' | 'rating';

const TABS: { id: Tab; label: string }[] = [
  { id: 'discover', label: 'Discover' },
  { id: 'all', label: 'All titles' },
];

function sortItems(items: Item[], sort: Sort): Item[] {
  const sorted = [...items];
  if (sort === 'added') sorted.sort((a, b) => b.addedAt - a.addedAt);
  if (sort === 'year') sorted.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  if (sort === 'rating') sorted.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  return sorted;
}

const isUnwatched = (item: Item) => (item.kind === 'show' ? (item.unwatched ?? 0) > 0 : !item.progress?.watched);

const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

/** The letter a title files under, as the A–Z sort orders it: "The Matrix" under M, "2001" under #. */
export function titleLetter(title: string): string {
  const first = title.replace(/^(the|a|an)\s+/i, '').normalize('NFD').charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}

/**
 * A column of letters down the right edge; tapping one, or sliding a finger
 * along it, jumps to the first title under that letter.
 */
function LetterJump({ items, grid }: { items: Item[]; grid: React.RefObject<HTMLDivElement | null> }) {
  const first = useMemo(() => {
    const found = new Map<string, number>();
    items.forEach((item, index) => {
      const letter = titleLetter(item.title);
      if (!found.has(letter)) found.set(letter, index);
    });
    return found;
  }, [items]);
  const [current, setCurrent] = useState('');

  const jump = (letter: string | undefined) => {
    const index = letter === undefined ? undefined : first.get(letter);
    if (index === undefined || letter === current) return;
    setCurrent(letter!);
    (grid.current?.children[index] as HTMLElement | undefined)?.scrollIntoView({ block: 'start' });
  };
  const letterAt = (event: PointerEvent) => (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.dataset.letter;

  return (
    <nav
      className="letter-jump"
      aria-label="Jump to letter"
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId);
        jump(letterAt(event));
      }}
      onPointerMove={event => event.buttons && jump(letterAt(event))}
      onPointerUp={() => setCurrent('')}
    >
      {LETTERS.map(letter => (
        <button
          key={letter}
          data-letter={letter}
          disabled={!first.has(letter)}
          aria-label={letter === '#' ? 'Numbers and symbols' : letter}
          onKeyDown={event => event.key === 'Enter' && jump(letter)}
        >
          {letter}
        </button>
      ))}
    </nav>
  );
}

/** The poster grid with its sort and filter, for All titles and a chosen genre. */
function Grid({ items, empty }: { items: Item[]; empty: string }) {
  const [sort, setSort] = useState<Sort>('title');
  const [unwatchedOnly, setUnwatchedOnly] = useState(false);
  const shown = useMemo(() => sortItems(unwatchedOnly ? items.filter(isUnwatched) : items, sort), [items, sort, unwatchedOnly]);
  const grid = useRef<HTMLDivElement>(null);
  return (
    <>
      <div className="library-tools">
        <span className="muted">{shown.length.toLocaleString()} {shown.length === 1 ? 'title' : 'titles'}</span>
        <div className="spacer" />
        <label className="check">
          <input type="checkbox" checked={unwatchedOnly} onChange={event => setUnwatchedOnly(event.target.checked)} /> Unwatched
        </label>
        <select value={sort} onChange={event => setSort(event.target.value as Sort)} aria-label="Sort by">
          <option value="title">A–Z</option>
          <option value="added">Recently added</option>
          <option value="year">Release year</option>
          <option value="rating">Rating</option>
        </select>
      </div>
      {shown.length === 0 ? <p className="muted">{items.length ? 'Everything here is watched.' : empty}</p> : (
        <>
          <div className="grid" ref={grid}>{shown.map(item => <PosterCard key={item.id} item={item} />)}</div>
          {/* Letters only mean something in A–Z order, and help only once there's a lot to scroll. */}
          {sort === 'title' && shown.length > 40 && <LetterJump items={shown} grid={grid} />}
        </>
      )}
    </>
  );
}

function DiscoverTab({ id }: { id: number }) {
  const [data, setData] = useState<Discover | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let tries = 0;
    const load = () =>
      api.discover(id).then(
        next => {
          if (stopped) return;
          setData(next);
          // Online rankings are fetched the first time someone looks; fill them in when they arrive.
          if (next.chartsPending && ++tries < 8) timer = window.setTimeout(load, 2500);
        },
        caught => !stopped && setError((caught as Error).message),
      );
    void load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <div className="spinner" />;
  if (!data.rows.length) return <p className="muted">No titles found in this folder yet.</p>;
  return (
    <div className="rows">
      {data.rows.map(row => (
        <Row
          key={row.id}
          title={row.title}
          note={row.note}
          link={row.genre ? { to: `/search?genre=${encodeURIComponent(row.genre)}`, label: 'See all' } : undefined}
        >
          {row.items.map(item => (row.wide ? <WideCard key={item.id} item={item} /> : <PosterCard key={item.id} item={item} sub={row.id === 'recent' ? addedLabel(item) : undefined} />))}
        </Row>
      ))}
      {data.chartsPending && <p className="muted small">Fetching what's trending…</p>}
    </div>
  );
}

export function LibraryPage({ id }: { id: number }) {
  const path = usePath();
  const params = new URLSearchParams(path.split('?')[1] ?? '');
  const tab: Tab = TABS.some(entry => entry.id === params.get('tab')) ? (params.get('tab') as Tab) : 'discover';
  const base = `/library/${id}`;

  const [library, setLibrary] = useState<Library | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.libraries().then(list => setLibrary(list.find(entry => entry.id === id) ?? null), () => {});
  }, [id]);

  // Every title is only needed for the grid tabs; Discover loads its own rows.
  const needsAll = tab !== 'discover' && !!library && (library.kind === 'movies' || library.kind === 'shows');
  useEffect(() => {
    if (needsAll && !items) api.libraryItems(id).then(setItems, caught => setError((caught as Error).message));
  }, [id, needsAll, items]);

  if (library?.kind === 'music') return <MusicLibrary library={library} />;
  if (library?.kind === 'audiobooks') return <BookLibrary library={library} />;
  const noun = library?.kind === 'shows' ? 'shows' : 'movies';
  return (
    <>
      <div className="page-header library-header">
        <h1>{library?.name ?? 'Library'}</h1>
        {library?.itemCount !== undefined && <span className="muted">{library.itemCount.toLocaleString()} {noun}</span>}
        <nav className="library-tabs" aria-label="Library views">
          {TABS.map(entry => (
            <button
              key={entry.id}
              className={entry.id === tab ? 'chip active' : 'chip'}
              aria-current={entry.id === tab ? 'page' : undefined}
              onClick={() => navigate(entry.id === 'discover' ? base : `${base}?tab=${entry.id}`)}
            >
              {entry.label}
            </button>
          ))}
        </nav>
      </div>
      {library?.scanning && <p className="muted scan-note">Scanning this library… new titles will appear when you reload.</p>}
      {!library ? <div className="spinner" /> : tab === 'discover' && <DiscoverTab id={id} />}
      {needsAll && (error ? <p className="error">{error}</p> : !items ? <div className="spinner" /> : <Grid items={items} empty="No titles found in this folder yet." />)}
    </>
  );
}
