/**
 * The page for one title. A movie shows its artwork, details and play
 * controls; a show adds season tabs and an episode list; an episode links back
 * to its show.
 */
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { addedLabel, api, clock, episodeCode, qualityClass, type Item, type ItemDetail, type MatchCandidate, runtime, type User } from '../api';
import { PosterCard, Row } from '../components/Cards';
import { Icon } from '../components/Icon';
import { Overview } from '../components/Overview';
import { MediaInfoDialog } from '../components/MediaInfo';
import { ImagesEditor, MetadataEditor, SubtitlesDialog, type TitleAction, TitleMenu } from '../components/TitleMenu';
import { TabStrip } from '../components/TabStrip';
import { usePreferences } from '../prefs';
import { Link } from '../router';

function PlayButtons({ item }: { item: Item }) {
  // The player resumes only past the first few seconds, so the button says so only then.
  const resumable = (item.progress?.position ?? 0) > 5 && !item.progress!.watched;
  return (
    <>
      <Link to={`/watch/${item.id}`} className="button primary"><Icon name="play" size={18} /> {resumable ? `Resume from ${clock(item.progress!.position)}` : 'Play'}</Link>
      {resumable && <Link to={`/watch/${item.id}?start=0`} className="button glass">Play from start</Link>}
    </>
  );
}

/** Short badges for the picture and tracks: 4K, HDR, the codec, and how many audio and subtitle tracks there are. */
function TechBadges({ detail }: { detail: ItemDetail }) {
  const media = detail.media;
  const badges: string[] = [];
  if (media) {
    // By width as well as height: a widescreen 1080p film is often 1920×800, which isn't 720p.
    const quality = qualityClass(media.width, media.height);
    badges.push(quality === '4K' || quality === '1080p' || quality === '720p' ? quality : 'SD');
    if (media.hdr) badges.push('HDR');
    badges.push(media.codec === 'hevc' ? 'HEVC' : media.codec.toUpperCase());
  }
  if ((detail.audioTracks?.length ?? 0) > 1) badges.push(`${detail.audioTracks!.length} audio`);
  if (detail.subtitles?.length) badges.push('CC');
  return <>{badges.map(badge => <span key={badge} className="tech">{badge}</span>)}</>;
}

/** Admin dialog for pointing a movie or show at the right entry, from any metadata source, when the automatic match was wrong. */
function FixMatch({ item, onClose, onMatched }: { item: Item; onClose: () => void; onMatched: () => void }) {
  const [query, setQuery] = useState(item.title);
  const [year, setYear] = useState(item.year ? String(item.year) : '');
  const [results, setResults] = useState<MatchCandidate[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const search = (event?: FormEvent) => {
    event?.preventDefault();
    setError('');
    setResults(null);
    api.matchCandidates(item.id, query, year).then(setResults, caught => setError((caught as Error).message));
  };
  useEffect(() => search(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = (candidate: MatchCandidate) => {
    setBusy(true);
    api.setMatch(item.id, candidate.source, candidate.id).then(onMatched, caught => {
      setError((caught as Error).message);
      setBusy(false);
    });
  };

  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="fix-match-title">
        <div className="panel-head">
          <h2 id="fix-match-title">Fix match</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        <p className="muted small">Pick the right title. Kino will fetch its artwork and details and keep this choice on future scans.</p>
        <form className="form-row" onSubmit={search}>
          <label className="grow">Title<input value={query} onChange={event => setQuery(event.target.value)} required maxLength={100} /></label>
          <label>Year<input value={year} onChange={event => setYear(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" style={{ width: 90 }} /></label>
          <button className="primary"><Icon name="search" size={16} /> Search</button>
        </form>
        {error && <p className="error">{error}</p>}
        {!results && !error && <div className="spinner" />}
        {results?.length === 0 && <p className="muted">No matches. Try a different title or remove the year.</p>}
        <ul className="match-list">
          {results?.map(candidate => (
            <li key={`${candidate.source}:${candidate.id}`}>
              <button disabled={busy} onClick={() => choose(candidate)}>
                <span><strong>{candidate.title}</strong> {candidate.year && <span className="muted">({candidate.year})</span>} <span className="pill">{candidate.sourceLabel}</span>{candidate.alsoOn?.map(other => <span key={other.source} className="pill">{other.sourceLabel}</span>)}</span>
                {candidate.overview && <span className="muted small">{candidate.overview}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Plays a title's trailer files in place; a file this browser can't play offers YouTube instead, if there is one. */
function TrailerDialog({ title, files, youtube, onClose }: { title: string; files: { id: number; name: string }[]; youtube: string | null; onClose: () => void }) {
  const [current, setCurrent] = useState(files[0]!);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className="modal trailer-modal" role="dialog" aria-modal="true" aria-labelledby="trailer-title">
        <div className="panel-head">
          <h2 id="trailer-title">{title} · {current.name}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        {failed ? (
          <p className="notice">
            This browser can't play this trailer file.
            {youtube && <> <a className="text-link" href={`https://www.youtube.com/watch?v=${youtube}`} target="_blank" rel="noopener noreferrer">Watch the trailer on YouTube</a></>}
          </p>
        ) : (
          <video key={current.id} className="trailer-video" src={`/api/trailers/${current.id}`} controls autoPlay playsInline onError={() => setFailed(true)} />
        )}
        {files.length > 1 && (
          <div className="segmented" role="radiogroup" aria-label="Trailers">
            {files.map(file => (
              <button key={file.id} role="radio" aria-checked={file.id === current.id} className={file.id === current.id ? 'active' : ''} onClick={() => { setCurrent(file); setFailed(false); }}>{file.name}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function DetailPage({ id, user }: { id: number; user: User }) {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [fixing, setFixing] = useState(false);
  /** The ⋯ menu's dialog that's open: edit metadata, images, or subtitles. */
  const [editing, setEditing] = useState<'metadata' | 'images' | 'subtitles' | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const { preferences } = usePreferences();
  const [watchingTrailer, setWatchingTrailer] = useState(false);
  /** The movie or episode whose media info is open. */
  const [infoFor, setInfoFor] = useState<{ id: number; title: string } | null>(null);
  const closeInfo = useCallback(() => setInfoFor(null), []);

  const load = () => api.item(id).then(setDetail, caught => setError((caught as Error).message));
  useEffect(() => {
    void load();
  }, [id]);

  const seasons = useMemo(() => {
    const groups = new Map<number, Item[]>();
    for (const episode of detail?.episodes ?? []) groups.set(episode.season ?? 0, [...(groups.get(episode.season ?? 0) ?? []), episode]);
    return groups;
  }, [detail]);

  // Open the season holding the next unwatched episode.
  useEffect(() => {
    if (season !== null || !detail?.episodes?.length) return;
    const nextUp = detail.episodes.find(episode => !episode.progress?.watched) ?? detail.episodes[0]!;
    setSeason(nextUp.season ?? 0);
  }, [detail, season]);

  if (error) return <p className="error">{error}</p>;
  if (!detail) return <div className="spinner" />;
  const { item } = detail;

  const toggleWatched = async (target: Item, watched: boolean) => {
    await api.setWatched(target.id, watched);
    await load();
  };

  const toggleFavorite = async () => {
    await api.setFavorite(item.id, !item.favorite);
    await load();
  };

  const onAction = (action: TitleAction) => {
    if (action === 'info') setInfoFor({ id: item.id, title: item.title });
    else if (action === 'fixMatch') setFixing(true);
    else setEditing(action);
  };

  const showWatched = item.kind === 'show' ? item.unwatched === 0 : !!item.progress?.watched;
  const nextUp = detail.episodes?.find(episode => !episode.progress?.watched);

  return (
    <div className="detail">
      {/* Dialogs go on the page itself, above the nav bar: the title page is its own layer (for its backdrop). */}
      {createPortal(<>
      {infoFor && <MediaInfoDialog itemId={infoFor.id} title={infoFor.title} onClose={closeInfo} />}
      {fixing && <FixMatch item={item} onClose={() => setFixing(false)} onMatched={() => { setFixing(false); void load(); }} />}
      {watchingTrailer && detail.trailers?.files.length ? (
        <TrailerDialog title={item.title} files={detail.trailers.files} youtube={detail.trailers.youtube} onClose={() => setWatchingTrailer(false)} />
      ) : null}
      {editing === 'metadata' && <MetadataEditor itemId={item.id} onClose={closeEditor} onSaved={() => void load()} />}
      {editing === 'images' && <ImagesEditor itemId={item.id} onClose={closeEditor} onChanged={() => void load()} />}
      {editing === 'subtitles' && (
        <SubtitlesDialog itemId={item.id} tracks={detail.subtitles ?? []} language={preferences.subtitleLanguage || navigator.language} onClose={closeEditor} onChanged={() => void load()} />
      )}
      </>, document.body)}
      {item.backdrop && <div className="detail-backdrop" style={{ backgroundImage: `url(${item.backdrop})` }} />}
      <div className="detail-main">
        <div className="detail-poster">{item.poster ? <img src={item.poster} alt="" /> : <div className="placeholder"><span>{item.title}</span></div>}</div>
        <div className="detail-info">
          {item.kind === 'episode' && item.showId && <Link to={`/item/${item.showId}`} className="text-link"><Icon name="back" size={14} /> {item.showTitle}</Link>}
          {item.logo ? <h1 className="title-logo"><img src={item.logo} alt={item.title} /></h1> : <h1>{item.title}</h1>}
          <div className="meta">
            {item.kind === 'episode' && <span>{episodeCode(item)}</span>}
            {item.year && <span>{item.year}</span>}
            {item.addedAt > 0 && <span title={new Date(item.addedAt).toLocaleString()}>{addedLabel(item)}</span>}
            {item.duration && <span>{runtime(item.duration)}</span>}
            {item.contentRating && <span className="tech">{item.contentRating}</span>}
            {item.rating && <span className="rating" title="Audience rating"><Icon name="star" size={14} /> {item.rating.toFixed(1)}</span>}
            {item.kind === 'show' && <span>{seasons.size} season{seasons.size === 1 ? '' : 's'} · {item.episodeCount} episodes</span>}
            <TechBadges detail={detail} />
            {showWatched && <span className="pill good"><Icon name="check" size={12} /> Watched</span>}
          </div>
          {item.genres.length > 0 && (
            <div className="genre-chips">{item.genres.map(genre => <Link key={genre} to={`/search?genre=${encodeURIComponent(genre)}`} className="chip">{genre}</Link>)}</div>
          )}
          {detail.tagline && item.kind !== 'episode' && <p className="tagline">{detail.tagline}</p>}
          {item.overview && <Overview text={item.overview} />}
          <div className="actions">
            {item.kind === 'show' ? (
              nextUp && <Link to={`/watch/${nextUp.id}`} className="button primary"><Icon name="play" size={18} /> {nextUp.progress?.position ? 'Resume' : 'Play'} {episodeCode(nextUp)}</Link>
            ) : (
              <PlayButtons item={item} />
            )}
            {item.kind !== 'episode' && (
              <button className={item.favorite ? 'glass on favorite' : 'glass favorite'} onClick={toggleFavorite} aria-pressed={!!item.favorite} title={item.favorite ? 'Remove from favorites' : 'Add to favorites'}>
                <Icon name="heart" size={18} /> Favorite
              </button>
            )}
            <button className="glass" onClick={() => toggleWatched(item, !showWatched)}><Icon name={showWatched ? 'close' : 'check'} size={18} /> {showWatched ? 'Mark unwatched' : 'Mark watched'}</button>
            {detail.trailers?.files.length ? (
              <button className="glass" onClick={() => setWatchingTrailer(true)}><Icon name="film" size={18} /> Trailer</button>
            ) : detail.trailers?.youtube ? (
              // Kino never loads YouTube itself: the trailer opens there, in a new tab, only when asked for.
              <a className="button glass" href={`https://www.youtube.com/watch?v=${detail.trailers.youtube}`} target="_blank" rel="noopener noreferrer" title="Opens YouTube in a new tab">
                <Icon name="film" size={18} /> Trailer <span className="muted small">YouTube ↗</span>
              </a>
            ) : null}
            <TitleMenu item={item} isAdmin={user.isAdmin} onAction={onAction} onListChanged={() => void load()} onRefreshed={() => void load()} />
          </div>
          {detail.cast.length > 0 && item.kind !== 'episode' && (
            <div className="cast">
              <h3>Cast</h3>
              <ul>
                {detail.cast.slice(0, 12).map(member => {
                  const body = (
                    <>
                      {member.photo ? <img className="cast-photo" src={member.photo} alt="" loading="lazy" /> : <span className="cast-photo initials" aria-hidden="true">{member.name.split(' ').map(part => part[0]).slice(0, 2).join('')}</span>}
                      <span className="cast-name"><strong>{member.name}</strong>{member.character && <span className="muted small">{member.character}</span>}</span>
                    </>
                  );
                  return <li key={member.name + (member.character ?? '')}>{member.id ? <Link to={`/person/${member.id}`} className="cast-link">{body}</Link> : <span className="cast-link">{body}</span>}</li>;
                })}
              </ul>
            </div>
          )}
        </div>
      </div>

      {item.kind === 'show' && season !== null && (
        <section className="episodes">
          <TabStrip label="seasons" selected={season}>
            {[...seasons.keys()].map(number => (
              <button key={number} role="tab" aria-selected={number === season} className={number === season ? 'tab active' : 'tab'} onClick={() => setSeason(number)}>
                {number === 0 ? 'Specials' : `Season ${number}`}
              </button>
            ))}
          </TabStrip>
          <ol className="episode-list">
            {(seasons.get(season) ?? []).map(episode => {
              const percent = episode.progress && !episode.progress.watched && episode.duration ? (episode.progress.position / episode.duration) * 100 : null;
              return (
                <li key={episode.id} className="episode">
                  <Link to={`/watch/${episode.id}`} className="episode-still">
                    {episode.poster && episode.poster !== item.poster ? <img src={episode.poster} alt="" loading="lazy" /> : <div className="placeholder"><span>{episode.episode}</span></div>}
                    <span className="play-overlay"><Icon name="play" size={22} /></span>
                    {percent !== null && <div className="progress"><div style={{ width: `${percent}%` }} /></div>}
                  </Link>
                  <div className="episode-info">
                    <div className="episode-title">
                      <span className="muted">{episode.episode}.</span> {episode.title}
                      {episode.progress?.watched && <span className="pill good"><Icon name="check" size={12} /></span>}
                    </div>
                    <div className="muted small">{runtime(episode.duration)}</div>
                    {episode.overview && <p className="small">{episode.overview}</p>}
                  </div>
                  <div className="episode-actions">
                    <button className="icon-button" onClick={() => setInfoFor({ id: episode.id, title: `${episodeCode(episode)} ${episode.title}` })} aria-label={`Media info for ${episode.title}`} title="Media info">
                      <Icon name="info" size={18} />
                    </button>
                    <button className="icon-button" onClick={() => toggleWatched(episode, !episode.progress?.watched)} aria-label={episode.progress?.watched ? 'Mark unwatched' : 'Mark watched'} title={episode.progress?.watched ? 'Mark unwatched' : 'Mark watched'}>
                      <Icon name={episode.progress?.watched ? 'close' : 'check'} size={18} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {detail.collection && (
        <div className="in-collection">
          <Row title={`${detail.collection.name} collection`} link={{ to: `/collection/${detail.collection.id}`, label: 'View collection' }}>
            {detail.collection.items.map(entry => <PosterCard key={entry.id} item={entry} />)}
          </Row>
        </div>
      )}

      {!!detail.similar?.length && (
        <div className="more-like-this">
          <Row title="More like this">{detail.similar.map(similar => <PosterCard key={similar.id} item={similar} />)}</Row>
        </div>
      )}
    </div>
  );
}
