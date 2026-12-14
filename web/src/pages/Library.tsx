/**
 * A library: three tabs under its name.
 * - Discover: rows like the home screen (trending, new releases, must watch,
 *   genres...), with online rankings matched to what's in the library.
 * - All: every title in a poster grid, with sorting and an unwatched filter.
 * - Genres: the library's genres; choosing one shows its titles.
 * The tab and genre live in the address, so Back and shared links work.
 */
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Discover, type Item, type Library } from '../api';
import { PosterCard, Row, WideCard } from '../components/Cards';
import { Link, navigate, usePath } from '../router';

type Tab = 'discover' | 'all' | 'genres';
type Sort = 'title' | 'added' | 'year' | 'rating';

const TABS: { id: Tab; label: string }[] = [
  { id: 'discover', label: 'Discover' },
  { id: 'all', label: 'All titles' },
  { id: 'genres', label: 'Genres' },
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

function DiscoverTab({ id, base }: { id: number; base: string }) {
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
          link={row.genre ? { to: `${base}?tab=genres&genre=${encodeURIComponent(row.genre)}`, label: 'See all' } : undefined}
        >
          {row.items.map(item => (row.wide ? <WideCard key={item.id} item={item} /> : <PosterCard key={item.id} item={item} />))}
        </Row>
      ))}
      {data.chartsPending && <p className="muted small">Fetching what's trending…</p>}
    </div>
  );
}

function GenresTab({ items, genre, base }: { items: Item[]; genre: string; base: string }) {
  const genres = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) for (const name of item.genres) counts.set(name, (counts.get(name) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [items]);
  const inGenre = useMemo(() => items.filter(item => item.genres.includes(genre)), [items, genre]);
  if (!genres.length) return <p className="muted">No genres yet. They appear once titles have been looked up.</p>;
  return (
    <>
      <div className="genre-chips library-genres">
        {genres.map(([name, count]) => (
          <Link key={name} to={`${base}?tab=genres&genre=${encodeURIComponent(name)}`} className={name === genre ? 'chip active' : 'chip'}>
            {name} <span className="muted">{count}</span>
          </Link>
        ))}
      </div>
      {genre ? <Grid key={genre} items={inGenre} empty="Nothing in this genre." /> : <p className="muted">Choose a genre.</p>}
    </>
  );
}

export function LibraryPage({ id }: { id: number }) {
  const path = usePath();
  const params = new URLSearchParams(path.split('?')[1] ?? '');
  const tab: Tab = TABS.some(entry => entry.id === params.get('tab')) ? (params.get('tab') as Tab) : 'discover';
  const genre = params.get('genre') ?? '';
  const base = `/library/${id}`;

  const [library, setLibrary] = useState<Library | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.libraries().then(list => setLibrary(list.find(entry => entry.id === id) ?? null), () => {});
  }, [id]);

  // Every title is only needed for the grid tabs; Discover loads its own rows.
  const needsAll = tab !== 'discover';
  useEffect(() => {
    if (needsAll && !items) api.libraryItems(id).then(setItems, caught => setError((caught as Error).message));
  }, [id, needsAll, items]);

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
      {library?.scanning && <p className="muted">Scanning this library… new titles will appear when you reload.</p>}
      {tab === 'discover' && <DiscoverTab id={id} base={base} />}
      {needsAll && (error ? <p className="error">{error}</p> : !items ? <div className="spinner" /> : tab === 'all' ? (
        <Grid items={items} empty="No titles found in this folder yet." />
      ) : (
        <GenresTab items={items} genre={genre} base={base} />
      ))}
    </>
  );
}
