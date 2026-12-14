/** Title search results for the query in the URL (`/search?q=`). */
import { useEffect, useState } from 'react';
import { type Album, api, type Artist, type Book, type Item } from '../api';
import { PosterCard } from '../components/Cards';
import { BookCard } from './Audiobooks';
import { AlbumCard, ArtistCard } from './Music';

export function SearchPage() {
  const params = new URLSearchParams(location.search);
  const query = params.get('q') ?? '';
  const genre = params.get('genre') ?? '';
  const [results, setResults] = useState<Item[] | null>(null);
  const [audio, setAudio] = useState<{ albums: Album[]; artists: Artist[]; books: Book[] }>({ albums: [], artists: [], books: [] });

  useEffect(() => {
    setResults(null);
    setAudio({ albums: [], artists: [], books: [] });
    (genre ? api.browse(genre) : api.search(query)).then(setResults, () => setResults([]));
    if (!genre && query) api.searchAudio(query).then(setAudio, () => {});
  }, [query, genre]);
  const audioCount = audio.albums.length + audio.artists.length + audio.books.length;

  return (
    <>
      <div className="page-header"><h1>{genre ? genre : `Results for “${query}”`}</h1>{results && <span className="muted">{results.length + audioCount} results</span>}</div>
      {!results ? <div className="spinner" /> : results.length === 0 && !audioCount ? <p className="muted">No titles match.</p> : (
        <>
          {results.length > 0 && <div className="grid">{results.map(item => <PosterCard key={item.id} item={item} />)}</div>}
          {audio.artists.length > 0 && <><h2 className="section-title">Artists</h2><div className="grid album-grid">{audio.artists.map(artist => <ArtistCard key={artist.id} artist={artist} />)}</div></>}
          {audio.albums.length > 0 && <><h2 className="section-title">Albums</h2><div className="grid album-grid">{audio.albums.map(album => <AlbumCard key={album.id} album={album} />)}</div></>}
          {audio.books.length > 0 && <><h2 className="section-title">Audiobooks</h2><div className="grid album-grid">{audio.books.map(book => <BookCard key={book.id} book={book} />)}</div></>}
        </>
      )}
    </>
  );
}
