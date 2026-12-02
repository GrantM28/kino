/** Title search results for the query in the URL (`/search?q=`). */
import { useEffect, useState } from 'react';
import { api, type Item } from '../api';
import { PosterCard } from '../components/Cards';

export function SearchPage() {
  const params = new URLSearchParams(location.search);
  const query = params.get('q') ?? '';
  const genre = params.get('genre') ?? '';
  const [results, setResults] = useState<Item[] | null>(null);

  useEffect(() => {
    setResults(null);
    (genre ? api.browse(genre) : api.search(query)).then(setResults, () => setResults([]));
  }, [query, genre]);

  return (
    <>
      <div className="page-header"><h1>{genre ? genre : `Results for “${query}”`}</h1>{results && <span className="muted">{results.length} titles</span>}</div>
      {!results ? <div className="spinner" /> : results.length === 0 ? <p className="muted">No titles match.</p> : (
        <div className="grid">{results.map(item => <PosterCard key={item.id} item={item} />)}</div>
      )}
    </>
  );
}
