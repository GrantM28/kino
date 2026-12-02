/** A library's full poster grid, with sorting and an unwatched filter. */
import { useEffect, useMemo, useState } from 'react';
import { api, type Item, type Library } from '../api';
import { PosterCard } from '../components/Cards';

type Sort = 'title' | 'added' | 'year';

export function LibraryPage({ id }: { id: number }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [sort, setSort] = useState<Sort>('title');
  const [unwatchedOnly, setUnwatchedOnly] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.libraryItems(id).then(setItems, caught => setError((caught as Error).message));
    api.libraries().then(list => setLibrary(list.find(entry => entry.id === id) ?? null), () => {});
  }, [id]);

  const shown = useMemo(() => {
    if (!items) return [];
    const filtered = unwatchedOnly ? items.filter(item => (item.kind === 'show' ? (item.unwatched ?? 0) > 0 : !item.progress?.watched)) : items;
    const sorted = [...filtered];
    if (sort === 'added') sorted.sort((a, b) => b.addedAt - a.addedAt);
    if (sort === 'year') sorted.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    return sorted;
  }, [items, sort, unwatchedOnly]);

  if (error) return <p className="error">{error}</p>;
  if (!items) return <div className="spinner" />;

  return (
    <>
      <div className="page-header">
        <h1>{library?.name ?? 'Library'}</h1>
        <span className="muted">{items.length} {library?.kind === 'shows' ? 'shows' : 'movies'}</span>
        <div className="spacer" />
        <label className="check">
          <input type="checkbox" checked={unwatchedOnly} onChange={event => setUnwatchedOnly(event.target.checked)} /> Unwatched
        </label>
        <select value={sort} onChange={event => setSort(event.target.value as Sort)} aria-label="Sort by">
          <option value="title">A–Z</option>
          <option value="added">Recently added</option>
          <option value="year">Release year</option>
        </select>
      </div>
      {library?.scanning && <p className="muted">Scanning this library… new titles will appear when you reload.</p>}
      {shown.length === 0 ? (
        <p className="muted">{items.length ? 'Everything here is watched.' : 'No titles found in this folder yet.'}</p>
      ) : (
        <div className="grid">{shown.map(item => <PosterCard key={item.id} item={item} />)}</div>
      )}
    </>
  );
}
