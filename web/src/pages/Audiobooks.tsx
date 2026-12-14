/**
 * Audiobooks: a library's books (with the ones you're partway through first)
 * and a book's page with its chapters. Your place is saved as you listen and
 * picked up on any device.
 */
import { useEffect, useMemo, useState } from 'react';
import { ago, api, type Book, type BookDetail, type Library, runtime } from '../api';
import { clockTime, useAudioPlayer } from '../components/AudioPlayer';
import { AudioMenu } from '../components/AudioMenu';
import { Row } from '../components/Cards';
import { Icon } from '../components/Icon';
import { Overview } from '../components/Overview';
import { Link } from '../router';

const progressPercent = (book: Book) => (book.progress && book.duration ? (book.progress.finished ? 100 : Math.min(100, (book.progress.position / book.duration) * 100)) : null);

export function BookCard({ book, sub }: { book: Book; sub?: string }) {
  const percent = progressPercent(book);
  return (
    <Link to={`/book/${book.id}`} className="album-card book-card">
      <div className="cover">
        {book.cover ? <img src={book.cover} alt="" loading="lazy" /> : <span className="cover-fallback text"><Icon name="book" size={28} /><span>{book.title}</span></span>}
        {book.progress?.finished && <span className="badge watched" title="Finished"><Icon name="check" size={13} /></span>}
        {percent !== null && !book.progress?.finished && percent > 0 && <div className="progress"><div style={{ width: `${percent}%` }} /></div>}
      </div>
      <div className="card-title">{book.title}</div>
      <div className="card-sub">{sub ?? book.author ?? ''}</div>
    </Link>
  );
}

const left = (book: Book) => (book.progress && book.duration ? `${runtime(book.duration - book.progress.position)} left` : undefined);

export function BookLibrary({ library }: { library: Library }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.books>> | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<'author' | 'title' | 'added'>('author');
  useEffect(() => {
    api.books(library.id).then(setData, caught => setError((caught as Error).message));
  }, [library.id]);
  const needle = filter.trim().toLowerCase();
  const books = useMemo(() => {
    const list = (data?.books ?? []).filter(book => !needle || `${book.title} ${book.author ?? ''} ${book.narrator ?? ''}`.toLowerCase().includes(needle));
    if (sort === 'title') return [...list].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    if (sort === 'added') return [...list].sort((a, b) => b.addedAt - a.addedAt);
    return list;
  }, [data, needle, sort]);

  return (
    <>
      <div className="page-header library-header">
        <h1>{library.name}</h1>
        {data && <span className="muted">{data.books.length.toLocaleString()} books</span>}
      </div>
      {library.scanning && <p className="muted scan-note">Scanning this library… new books will appear when you reload.</p>}
      {error ? <p className="error">{error}</p> : !data ? <div className="spinner" /> : !data.books.length ? <p className="muted">No audiobooks found in this folder yet.</p> : (
        <>
          {!needle && (
            <div className="rows">
              {data.listening.length > 0 && <Row title="Continue listening">{data.listening.map(book => <BookCard key={book.id} book={book} sub={left(book)} />)}</Row>}
              <Row title="Recently added">{data.recent.map(book => <BookCard key={book.id} book={book} sub={`Added ${ago(book.addedAt)}`} />)}</Row>
            </div>
          )}
          <div className="grid-toolbar">
            <input type="search" placeholder="Filter by title, author or narrator" value={filter} onChange={event => setFilter(event.target.value)} aria-label="Filter" />
            <select value={sort} onChange={event => setSort(event.target.value as typeof sort)} aria-label="Sort">
              <option value="author">Author</option>
              <option value="title">Title</option>
              <option value="added">Recently added</option>
            </select>
          </div>
          <div className="grid album-grid">{books.map(book => <BookCard key={book.id} book={book} />)}</div>
        </>
      )}
    </>
  );
}

export function BookPage({ id, isAdmin }: { id: number; isAdmin: boolean }) {
  const [book, setBook] = useState<BookDetail | null>(null);
  const [error, setError] = useState('');
  const player = useAudioPlayer();
  useEffect(() => {
    api.book(id).then(setBook, caught => setError((caught as Error).message));
  }, [id]);
  if (error) return <p className="error">{error}</p>;
  if (!book) return <div className="spinner" />;

  const active = player.source?.kind === 'book' && player.source.book.id === book.id;
  const position = active ? player.position : book.progress && !book.progress.finished ? book.progress.position : 0;
  const started = position > 0;
  const chapterIndex = book.chapters.reduce((found, chapter, index) => (chapter.start <= position + 0.5 ? index : found), -1);
  const percent = book.duration ? Math.min(100, (position / book.duration) * 100) : 0;
  const mark = async (finished: boolean) => {
    if (active) player.stop();
    await api.saveBookProgress(book.id, finished ? (book.duration ?? 0) : 0, finished);
    setBook(await api.book(book.id));
  };

  return (
    <div className="audio-detail">
      <header className="audio-hero">
        <div className="cover large book">{book.cover ? <img src={book.cover} alt="" /> : <span className="cover-fallback text"><Icon name="book" size={48} /><span>{book.title}</span></span>}</div>
        <div className="audio-hero-text">
          <span className="eyebrow">Audiobook</span>
          <h1>{book.title}</h1>
          <p className="meta">
            {book.author && <span>{book.author}</span>}
            {book.narrator && <span>Read by {book.narrator}</span>}
            {book.year && <span>{book.year}</span>}
            {book.duration && <span>{runtime(book.duration)}</span>}
            {book.chapters.length > 1 && <span>{book.chapters.length} chapters</span>}
          </p>
          {started && (
            <div className="book-progress">
              <div className="bar"><div style={{ width: `${percent}%` }} /></div>
              <span className="muted small">{book.duration ? `${runtime(book.duration - position) || 'Under a minute'} left` : clockTime(position)}</span>
            </div>
          )}
          <div className="actions">
            {active ? (
              <button className="primary" onClick={player.toggle}><Icon name={player.playing ? 'pause' : 'play'} size={18} /> {player.playing ? 'Pause' : 'Resume'}</button>
            ) : (
              <button className="primary" onClick={() => player.playBook(book)}><Icon name="play" size={18} /> {started ? 'Resume' : book.progress?.finished ? 'Listen again' : 'Listen'}</button>
            )}
            {started && !active && <button onClick={() => player.playBook(book, 0)}><Icon name="refresh" size={16} /> From the start</button>}
            {book.progress?.finished
              ? <button onClick={() => void mark(false)}>Mark as not finished</button>
              : <button onClick={() => void mark(true)}><Icon name="check" size={16} /> Mark as finished</button>}
            {isAdmin && <AudioMenu kind="book" id={book.id} title={book.title} by={book.author} onChanged={() => void api.book(book.id).then(setBook)} />}
          </div>
          {book.overview && <Overview text={book.overview} />}
          {book.genres.length > 0 && <p className="muted small">{book.genres.join(' · ')}</p>}
        </div>
      </header>
      {book.chapters.length > 1 && (
        <>
          <h2 className="section-title">Chapters</h2>
          <ol className="track-list">
            {book.chapters.map((chapter, index) => {
              const current = index === chapterIndex && (active || started);
              return (
                <li key={index}>
                  <button
                    className={current ? 'track current' : 'track'}
                    onClick={() => (active ? player.jump(index) : player.playBook(book, chapter.start))}
                  >
                    <span className="number">{current && active ? <Icon name={player.playing ? 'pause' : 'play'} size={14} /> : index + 1}</span>
                    <span className="name">{chapter.title}</span>
                    <span className="muted length">{clockTime(chapter.start)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}
