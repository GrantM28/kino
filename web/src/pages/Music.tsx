/**
 * Music: a library's albums and artists, an album with its tracks, and an
 * artist with their albums. Playing goes to the app-wide audio player, so it
 * carries on while you browse.
 */
import { useEffect, useMemo, useState } from 'react';
import { ago, api, type Album, type Artist, type Library, runtime, type Track } from '../api';
import { useAudioPlayer } from '../components/AudioPlayer';
import { AudioMenu } from '../components/AudioMenu';
import { Row } from '../components/Cards';
import { Icon } from '../components/Icon';
import { Link, navigate, usePath } from '../router';

export function AlbumCard({ album, sub }: { album: Album; sub?: string }) {
  return (
    <Link to={`/album/${album.id}`} className="album-card">
      <div className="cover">
        {album.cover ? <img src={album.cover} alt="" loading="lazy" /> : <span className="cover-fallback"><Icon name="audio" size={34} /></span>}
      </div>
      <div className="card-title">{album.title}</div>
      <div className="card-sub">{sub ?? album.artist.name}</div>
    </Link>
  );
}

export function ArtistCard({ artist }: { artist: Artist }) {
  return (
    <Link to={`/artist/${artist.id}`} className="album-card artist-card">
      <div className="cover">
        {artist.image ? <img src={artist.image} alt="" loading="lazy" /> : <span className="cover-fallback initial">{artist.name.charAt(0).toUpperCase()}</span>}
      </div>
      <div className="card-title">{artist.name}</div>
      <div className="card-sub">{artist.albumCount} album{artist.albumCount === 1 ? '' : 's'}</div>
    </Link>
  );
}

type Tab = 'albums' | 'artists';

export function MusicLibrary({ library }: { library: Library }) {
  const path = usePath();
  const tab: Tab = new URLSearchParams(path.split('?')[1] ?? '').get('tab') === 'artists' ? 'artists' : 'albums';
  const [data, setData] = useState<Awaited<ReturnType<typeof api.music>> | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  useEffect(() => {
    api.music(library.id).then(setData, caught => setError((caught as Error).message));
  }, [library.id]);

  const needle = filter.trim().toLowerCase();
  const albums = useMemo(() => (data?.albums ?? []).filter(album => !needle || `${album.title} ${album.artist.name}`.toLowerCase().includes(needle)), [data, needle]);
  const artists = useMemo(() => (data?.artists ?? []).filter(artist => !needle || artist.name.toLowerCase().includes(needle)), [data, needle]);

  const base = `/library/${library.id}`;
  return (
    <>
      <div className="page-header library-header">
        <h1>{library.name}</h1>
        {data && <span className="muted">{data.albums.length.toLocaleString()} albums · {data.artists.length.toLocaleString()} artists</span>}
        <nav className="library-tabs" aria-label="Library views">
          {(['albums', 'artists'] as Tab[]).map(entry => (
            <button key={entry} className={entry === tab ? 'chip active' : 'chip'} aria-current={entry === tab ? 'page' : undefined} onClick={() => navigate(entry === 'albums' ? base : `${base}?tab=${entry}`)}>
              {entry === 'albums' ? 'Albums' : 'Artists'}
            </button>
          ))}
        </nav>
      </div>
      {library.scanning && <p className="muted scan-note">Scanning this library… new music will appear when you reload.</p>}
      {error ? <p className="error">{error}</p> : !data ? <div className="spinner" /> : !data.albums.length ? <p className="muted">No music found in this folder yet.</p> : (
        <>
          {tab === 'albums' && !needle && data.recent.length > 0 && (
            <div className="rows">
              <Row title="Recently added">{data.recent.map(album => <AlbumCard key={album.id} album={album} sub={`Added ${ago(album.addedAt)}`} />)}</Row>
            </div>
          )}
          <div className="grid-toolbar">
            <input type="search" placeholder={tab === 'albums' ? 'Filter albums' : 'Filter artists'} value={filter} onChange={event => setFilter(event.target.value)} aria-label="Filter" />
          </div>
          <div className="grid album-grid">
            {tab === 'albums' ? albums.map(album => <AlbumCard key={album.id} album={album} />) : artists.map(artist => <ArtistCard key={artist.id} artist={artist} />)}
          </div>
        </>
      )}
    </>
  );
}

/** On an album page, a track's artist shows only when it isn't the album's (a guest, or a compilation). */
function TrackList({ tracks, onPlay, showAlbum, albumArtist }: { tracks: Track[]; onPlay: (index: number) => void; showAlbum?: boolean; albumArtist?: string }) {
  const player = useAudioPlayer();
  const playingId = player.source?.kind === 'music' ? player.source.tracks[player.source.index]?.id : undefined;
  const discs = new Set(tracks.map(track => track.disc ?? 1)).size > 1;
  return (
    <ol className="track-list">
      {tracks.map((track, index) => {
        const current = track.id === playingId;
        const discStart = discs && (index === 0 || (tracks[index - 1]!.disc ?? 1) !== (track.disc ?? 1));
        return (
          <li key={track.id}>
            {discStart && <div className="disc-heading">Disc {track.disc ?? 1}</div>}
            <button className={current ? 'track current' : 'track'} onClick={() => (current ? player.toggle() : onPlay(index))} aria-label={`${current && player.playing ? 'Pause' : 'Play'} ${track.title}`}>
              <span className="number">{current ? <Icon name={player.playing ? 'pause' : 'play'} size={14} /> : (track.track ?? index + 1)}</span>
              <span className="name">
                {track.title}
                {(showAlbum || track.artist !== albumArtist) && <small className="muted">{showAlbum ? track.album.title : track.artist}</small>}
              </span>
              <span className="muted length">{track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, '0')}` : ''}</span>
            </button>
            <span className="track-actions">
              <button className="icon-button small" title="Play next" aria-label={`Play ${track.title} next`} onClick={() => player.enqueue([track], true)}><Icon name="next" size={14} /></button>
              <button className="icon-button small" title="Add to queue" aria-label={`Add ${track.title} to the queue`} onClick={() => player.enqueue([track], false)}><Icon name="plus" size={14} /></button>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function AlbumPage({ id, isAdmin }: { id: number; isAdmin: boolean }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.album>> | null>(null);
  const [error, setError] = useState('');
  const player = useAudioPlayer();
  const load = () => api.album(id).then(setData, caught => setError((caught as Error).message));
  useEffect(() => {
    void load();
  }, [id]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <div className="spinner" />;
  const { album, tracks, more } = data;
  return (
    <div className="audio-detail">
      <header className="audio-hero">
        <div className="cover large">{album.cover ? <img src={album.cover} alt="" /> : <span className="cover-fallback"><Icon name="audio" size={60} /></span>}</div>
        <div className="audio-hero-text">
          <span className="eyebrow">Album</span>
          <h1>{album.title}</h1>
          <p className="meta">
            <Link to={`/artist/${album.artist.id}`}>{album.artist.name}</Link>
            {album.year && <span>{album.year}</span>}
            <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
            {album.duration > 0 && <span>{runtime(album.duration)}</span>}
            {album.genres.length > 0 && <span>{album.genres.join(', ')}</span>}
          </p>
          <div className="actions">
            <button className="primary" onClick={() => player.playTracks(tracks, 0)}><Icon name="play" size={18} /> Play</button>
            <button onClick={() => player.playTracks(tracks, 0, { shuffle: true })}><Icon name="shuffle" size={16} /> Shuffle</button>
            {player.source?.kind === 'music' && <button onClick={() => player.enqueue(tracks, false)}><Icon name="plus" size={16} /> Add to queue</button>}
            {isAdmin && <AudioMenu kind="album" id={album.id} title={album.title} by={album.artist.name} onChanged={() => void load()} />}
          </div>
        </div>
      </header>
      <TrackList tracks={tracks} albumArtist={album.artist.name} onPlay={index => player.playTracks(tracks, index)} />
      {more.length > 0 && (
        <div className="rows">
          <Row title={`More by ${album.artist.name}`}>{more.map(other => <AlbumCard key={other.id} album={other} sub={other.year ? String(other.year) : ''} />)}</Row>
        </div>
      )}
    </div>
  );
}

export function ArtistPage({ id }: { id: number }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.artist>> | null>(null);
  const [error, setError] = useState('');
  const player = useAudioPlayer();
  useEffect(() => {
    api.artist(id).then(setData, caught => setError((caught as Error).message));
  }, [id]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <div className="spinner" />;
  const { artist, albums, tracks } = data;
  return (
    <div className="audio-detail">
      <header className="audio-hero">
        <div className="cover large round">{artist.image ? <img src={artist.image} alt="" /> : <span className="cover-fallback initial">{artist.name.charAt(0).toUpperCase()}</span>}</div>
        <div className="audio-hero-text">
          <span className="eyebrow">Artist</span>
          <h1>{artist.name}</h1>
          <p className="meta">
            <span>{albums.length} album{albums.length === 1 ? '' : 's'}</span>
            <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
          </p>
          <div className="actions">
            <button className="primary" onClick={() => player.playTracks(tracks, 0)}><Icon name="play" size={18} /> Play all</button>
            <button onClick={() => player.playTracks(tracks, 0, { shuffle: true })}><Icon name="shuffle" size={16} /> Shuffle</button>
          </div>
        </div>
      </header>
      <h2 className="section-title">Albums</h2>
      <div className="grid album-grid">{albums.map(album => <AlbumCard key={album.id} album={album} sub={album.year ? String(album.year) : ''} />)}</div>
    </div>
  );
}
