/**
 * Film series: a page per collection, its movies numbered in release order
 * with a button for the next one not yet watched, and a page listing every
 * collection.
 */
import { useEffect, useState } from 'react';
import { api, type Collection } from '../api';
import { PosterCard } from '../components/Cards';
import { Icon } from '../components/Icon';
import { Link } from '../router';

function years(collection: Collection): string {
  const known = collection.items.map(item => item.year).filter((year): year is number => !!year);
  if (!known.length) return '';
  const first = Math.min(...known);
  const last = Math.max(...known);
  return first === last ? String(first) : `${first}–${last}`;
}

export function CollectionPage({ id }: { id: number }) {
  const [collection, setCollection] = useState<Collection | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.collection(id).then(setCollection, caught => setError((caught as Error).message));
  }, [id]);

  if (error) return <p className="error">{error}</p>;
  if (!collection) return <div className="spinner" />;

  const watched = collection.items.filter(item => item.progress?.watched).length;
  const started = collection.items.find(item => item.progress && !item.progress.watched && item.progress.position > 0);
  const next = started ?? collection.items.find(item => !item.progress?.watched);
  const span = years(collection);

  return (
    <div className="collection">
      {collection.backdrop && <div className="detail-backdrop" style={{ backgroundImage: `url(${collection.backdrop})` }} />}
      <header className="collection-head">
        <span className="eyebrow">Collection</span>
        <h1>{collection.name}</h1>
        <p className="meta">
          <span>{collection.items.length} movies</span>
          {span && <span>{span}</span>}
          <span>{watched === collection.items.length ? 'All watched' : `${watched} of ${collection.items.length} watched`}</span>
        </p>
        <div className="collection-progress" aria-hidden="true">
          {collection.items.map(item => <span key={item.id} className={item.progress?.watched ? 'done' : item.id === next?.id ? 'next' : ''} />)}
        </div>
        <div className="actions">
          {next ? (
            <Link to={`/watch/${next.id}`} className="button primary">
              <Icon name="play" size={16} /> {started ? 'Resume' : watched ? 'Play next' : 'Play'}: {next.title}
            </Link>
          ) : (
            <Link to={`/watch/${collection.items[0]!.id}`} className="button primary"><Icon name="play" size={16} /> Watch again</Link>
          )}
        </div>
      </header>

      <ol className="collection-list">
        {collection.items.map((item, index) => (
          <li key={item.id}>
            <span className="collection-number">{String(index + 1).padStart(2, '0')}</span>
            <PosterCard item={item} />
          </li>
        ))}
      </ol>
    </div>
  );
}

export function CollectionsPage() {
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.collections().then(setCollections, caught => setError((caught as Error).message));
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!collections) return <div className="spinner" />;

  return (
    <div>
      <header className="page-header">
        <h1>Collections</h1>
        <span className="muted">{collections.length} {collections.length === 1 ? 'collection' : 'collections'}</span>
      </header>
      {collections.length ? (
        <div className="grid collection-grid">
          {collections.map(collection => (
            <Link key={collection.id} to={`/collection/${collection.id}`} className="collection-card">
              <div className="collection-stack">
                {collection.items.slice(0, 3).reverse().map(item => (
                  item.poster ? <img key={item.id} src={item.poster} alt="" loading="lazy" /> : <div key={item.id} className="placeholder"><span>{item.title}</span></div>
                ))}
              </div>
              <div className="card-title">{collection.name}</div>
              <div className="card-sub">{collection.items.length} movies{years(collection) && ` · ${years(collection)}`}</div>
            </Link>
          ))}
        </div>
      ) : (
        <p className="muted">Movies from the same series are grouped here once two of them are in your library.</p>
      )}
    </div>
  );
}
