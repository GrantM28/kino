/**
 * The home screen: a rotating banner of random titles, then the rows the user chose
 * in Appearance settings, in their chosen order. A brand-new server with no
 * libraries points admins to settings instead.
 */
import { type ReactElement, useEffect, useMemo, useState } from 'react';
import { addedLabel, api, type Home, type HomeRow, type Item, type LiveChannel, type User, type Album, type Book } from '../api';
import { BookCard } from './Audiobooks';
import { LiveCard, recentChannels } from './Live';
import { AlbumCard } from './Music';
import { PosterCard, Row, WideCard } from '../components/Cards';
import { Icon } from '../components/Icon';
import { usePreferences } from '../prefs';
import { Link } from '../router';

const HERO_SECONDS = 8;

function Hero({ items }: { items: Item[] }) {
  const { preferences } = usePreferences();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (items.length < 2 || paused || preferences.reduceMotion) return;
    const timer = window.setTimeout(() => setIndex(current => (current + 1) % items.length), HERO_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [index, items.length, paused, preferences.reduceMotion]);

  const featured = items[index % items.length]!;
  const title = featured.showTitle ?? featured.title;
  const detailId = featured.showId ?? featured.id;
  const resume = featured.kind !== 'show' && featured.progress?.position && !featured.progress.watched;

  return (
    <section className="hero" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={event => !event.currentTarget.contains(event.relatedTarget) && setPaused(false)} aria-roledescription="carousel" aria-label="Featured">
      {items.map((item, position) => (
        <div key={item.id} className={position === index ? 'hero-image visible' : 'hero-image'} style={{ backgroundImage: `url(${item.backdrop})` }} aria-hidden="true" />
      ))}
      <div className="hero-shade">
        <div className="hero-content" key={featured.id}>
          <span className="eyebrow">{featured.kind === 'movie' ? 'Movie' : 'Series'}{featured.year ? ` · ${featured.year}` : ''}</span>
          {featured.logo && featured.kind !== 'episode' ? <h1 className="title-logo"><img src={featured.logo} alt={title} /></h1> : <h1>{title}</h1>}
          {featured.overview && <p className="hero-overview">{featured.overview}</p>}
          <div className="actions">
            {featured.kind === 'show' ? (
              <Link to={`/item/${featured.id}`} className="button primary"><Icon name="play" size={18} /> Watch now</Link>
            ) : (
              <Link to={`/watch/${featured.id}`} className="button primary"><Icon name="play" size={18} /> {resume ? 'Resume' : 'Play'}</Link>
            )}
            <Link to={`/item/${detailId}`} className="button glass"><Icon name="info" size={18} /> More info</Link>
          </div>
        </div>
        {items.length > 1 && (
          <div className="hero-dots" role="tablist">
            {items.map((item, position) => (
              <button key={item.id} role="tab" aria-selected={position === index} aria-label={`Show ${item.showTitle ?? item.title}`} className={position === index ? 'dot active' : 'dot'} onClick={() => setIndex(position)} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** A kids profile's Home: the same few rows always, with big posters. */
const KIDS_ROWS: HomeRow[] = ['continue', 'mylist', 'favorites', 'recentMovies', 'recentShows'];

export function HomePage({ user }: { user: User }) {
  const { preferences } = usePreferences();
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState('');

  const [listening, setListening] = useState<{ books: Book[]; albums: Album[] }>({ books: [], albums: [] });

  const [live, setLive] = useState<LiveChannel[]>([]);

  useEffect(() => {
    api.home().then(setHome, caught => setError((caught as Error).message));
    api.listening().then(setListening, () => {});
  }, []);

  // What's on now: channels this browser watched first, then the guide's order.
  useEffect(() => {
    if (!preferences.homeRows.includes('liveNow')) return;
    let cancelled = false;
    api.liveStatus().then(status => (status.available ? api.liveChannels() : []), () => []).then(channels => {
      if (cancelled) return;
      const recent = recentChannels();
      const rank = (channel: LiveChannel) => (recent.includes(channel.id) ? recent.indexOf(channel.id) : recent.length);
      setLive(channels.filter(channel => channel.now && channel.now.end > Date.now()).map((channel, index) => ({ channel, index })).sort((a, b) => rank(a.channel) - rank(b.channel) || a.index - b.index).slice(0, 24).map(entry => entry.channel));
    });
    return () => {
      cancelled = true;
    };
  }, [preferences.homeRows.includes('liveNow')]);

  const featured = useMemo(() => {
    if (!home) return [];
    // The server picks a fresh random set each visit; an older server sends none.
    const pool = (home.featured?.length ? home.featured : [...home.continueWatching, ...home.recentMovies, ...home.recentShows]).filter(item => item.backdrop);
    const seen = new Set<number>();
    return pool.filter(item => {
      const key = item.showId ?? item.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 6);
  }, [home]);

  if (error) return <p className="error">{error}</p>;
  if (!home) return <div className="spinner" />;

  if (!home.recentMovies.length && !home.recentShows.length && !listening.albums.length && !listening.books.length) {
    return (
      <div className="empty-state">
        <div className="empty-icon"><Icon name="film" size={40} /></div>
        <h1>Your library is empty</h1>
        {user.isAdmin ? (
          <>
            <p>Add a movie or TV folder and Kino will scan it, fetch artwork, and get it ready to stream.</p>
            <Link to="/settings/libraries" className="button primary"><Icon name="plus" size={18} /> Add a library</Link>
          </>
        ) : (
          <p>Ask your server's admin to add a library.</p>
        )}
      </div>
    );
  }

  const rows: Record<HomeRow, ReactElement | null> = {
    continue: home.continueWatching.length ? <Row key="continue" title="Continue watching">{home.continueWatching.map(item => <WideCard key={item.id} item={item} />)}</Row> : null,
    newEpisodes: home.newEpisodes?.length ? <Row key="newEpisodes" title="New episodes">{home.newEpisodes.map(item => <PosterCard key={item.id} item={item} sub={`${item.newEpisodes} new episode${item.newEpisodes === 1 ? '' : 's'}`} />)}</Row> : null,
    recentMovies: home.recentMovies.length ? <Row key="recentMovies" title="Recently added movies">{home.recentMovies.map(item => <PosterCard key={item.id} item={item} sub={addedLabel(item)} />)}</Row> : null,
    liveNow: live.length ? <Row key="liveNow" title="On now" link={{ to: '/live', label: 'Guide' }}>{live.map(channel => <LiveCard key={channel.id} channel={channel} />)}</Row> : null,
    listening: listening.books.length ? <Row key="listening" title="Continue listening">{listening.books.map(book => <BookCard key={book.id} book={book} sub={book.author ?? undefined} />)}</Row> : null,
    recentMusic: listening.albums.length ? <Row key="recentMusic" title="Recently added music">{listening.albums.map(album => <AlbumCard key={album.id} album={album} />)}</Row> : null,
    recentShows: home.recentShows.length ? <Row key="recentShows" title="Recently updated shows">{home.recentShows.map(item => <PosterCard key={item.id} item={item} sub={addedLabel(item)} />)}</Row> : null,
    because: home.because ? (
      <Row key="because" title={`Because you watched ${home.because.basedOn.title}`}>{home.because.items.map(item => <PosterCard key={item.id} item={item} />)}</Row>
    ) : null,
    recommended: home.recommended ? (
      <Row key="recommended" title="Recommended for you" note={home.recommended.note}>{home.recommended.items.map(item => <PosterCard key={item.id} item={item} />)}</Row>
    ) : null,
    seasonal: home.seasonal ? (
      <Row key="seasonal" title={home.seasonal.title} note={home.seasonal.note}>{home.seasonal.items.map(item => <PosterCard key={item.id} item={item} />)}</Row>
    ) : null,
    favorites: home.favorites?.length ? <Row key="favorites" title="Favorites">{home.favorites.map(item => <PosterCard key={item.id} item={item} />)}</Row> : null,
    mylist: home.myList?.length ? <Row key="mylist" title="My List">{home.myList.map(item => <PosterCard key={item.id} item={item} />)}</Row> : null,
    genres: home.genres?.length ? (
      <section key="genres" className="row">
        <h2>Browse by genre</h2>
        <div className="genre-chips">
          {home.genres.map(genre => <Link key={genre.name} to={`/search?genre=${encodeURIComponent(genre.name)}`} className="chip">{genre.name} <span className="muted">{genre.count}</span></Link>)}
        </div>
      </section>
    ) : null,
  };

  return (
    <>
      {preferences.showHero && featured.length > 0 ? <Hero items={featured} /> : <div className="hero-spacer" />}
      <div className={user.kids ? 'rows kids-rows' : 'rows'}>{(user.kids ? KIDS_ROWS : preferences.homeRows).map(row => rows[row])}</div>
    </>
  );
}
