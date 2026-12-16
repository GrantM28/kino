/**
 * Live TV: a guide grid of channels against time, a player for a channel (or
 * a recording) with channel up and down, and the recordings list with series
 * rules. The server shares one tuner stream among everyone on a channel.
 */
import type Hls from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type LiveChannel, type LiveGuide, type LiveProgram, type LiveRecording, type LiveRule } from '../api';
import { detectCapabilities } from '../capabilities';
import { Icon } from '../components/Icon';
import { Link, navigate } from '../router';
import { tvMode } from '../remote';

const SLOT_MS = 30 * 60_000;
const GUIDE_HOURS = 6;
/** Pixels per minute in the guide grid. */
const PX_PER_MIN = 6;

const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (time: number) => {
  const date = new Date(time);
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
};
const span = (program: { start: number; end: number }) => `${clock(program.start)} – ${clock(program.end)}`;
const episodeLabel = (program: { season: number | null; episode: number | null; subtitle: string | null }) =>
  [program.season !== null && program.episode !== null ? `S${program.season} E${program.episode}` : null, program.subtitle].filter(Boolean).join(' · ');

function ChannelBadge({ channel }: { channel: Pick<LiveChannel, 'number' | 'name' | 'logo'> }) {
  return (
    <span className="channel-badge">
      {channel.logo ? <img src={channel.logo} alt="" loading="lazy" /> : <span className="channel-number">{channel.number}</span>}
      <span className="channel-text"><strong>{channel.number}</strong> {channel.name}</span>
    </span>
  );
}

// ---- Recently watched channels, for Home ------------------------------------------------

const RECENT_KEY = 'kino-recent-channels';

/** Channel ids this browser watched, most recent first. */
export function recentChannels(): number[] {
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((id): id is number => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

function rememberChannel(id: number): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentChannels().filter(other => other !== id)].slice(0, 20)));
  } catch {
    // Private browsing or full storage: Home just shows the guide order.
  }
}

/** Home's "On now" card: the channel, what's on, and how far into it. */
export function LiveCard({ channel }: { channel: LiveChannel }) {
  const program = channel.now!;
  const percent = Math.min(100, Math.max(0, ((Date.now() - program.start) / (program.end - program.start)) * 100));
  const left = Math.max(1, Math.round((program.end - Date.now()) / 60_000));
  return (
    <Link to={`/live/watch/${channel.id}`} className="wide-card live-card">
      <div className="still live-still">
        {channel.logo ? <img src={channel.logo} alt="" loading="lazy" /> : <span className="live-still-name">{channel.name}</span>}
        <span className="live-badge">Live</span>
        <span className="play-overlay"><Icon name="play" size={22} /></span>
        <div className="progress"><div style={{ width: `${percent}%` }} /></div>
      </div>
      <div className="card-title">{program.title}</div>
      <div className="card-sub">{channel.name} · {left} min left</div>
    </Link>
  );
}

// ---- The page ------------------------------------------------------------------------

export function LivePage({ tab }: { tab: string }) {
  return (
    <div className="live-page">
      <div className="page-header">
        <h1>Live TV</h1>
        <nav className="segmented" aria-label="Live TV">
          <Link to="/live" className={tab !== 'recordings' ? 'active' : ''}>Guide</Link>
          <Link to="/live/recordings" className={tab === 'recordings' ? 'active' : ''}>Recordings</Link>
        </nav>
      </div>
      {tab === 'recordings' ? <Recordings /> : <Guide />}
    </div>
  );
}

function Guide() {
  const [guide, setGuide] = useState<LiveGuide | null>(null);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<LiveProgram | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LiveProgram[] | null>(null);
  const [now, setNow] = useState(Date.now());
  const [favoritesOnly, setFavoritesOnly] = useState(() => localStorage.getItem('kino.guideFavorites') === '1');
  const from = Math.floor(now / SLOT_MS) * SLOT_MS + offset * 3 * 3600_000;

  const load = useCallback(() => api.liveGuide(from, GUIDE_HOURS).then(next => { setGuide(next); setError(''); }, caught => setError((caught as Error).message)), [from]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const search = (event: React.FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return setResults(null);
    api.searchLiveGuide(query.trim()).then(setResults, caught => setError((caught as Error).message));
  };

  const byChannel = useMemo(() => {
    const map = new Map<number, LiveProgram[]>();
    for (const program of guide?.programs ?? []) map.set(program.channelId, [...(map.get(program.channelId) ?? []), program]);
    return map;
  }, [guide]);
  const channels = new Map(guide?.channels.map(channel => [channel.id, channel]) ?? []);

  if (error && !guide) return <p className="error">{error}</p>;
  if (!guide) return <div className="spinner" />;
  if (!guide.channels.length) {
    return <p className="muted">No channels yet. An admin can add an HDHomeRun tuner or an IPTV playlist in <Link to="/settings/livetv" className="text-link">Settings › Live TV</Link>.</p>;
  }

  const toggleFavorite = (channel: LiveChannel) => {
    const favorite = !channel.favorite;
    setGuide(current => current && { ...current, channels: current.channels.map(entry => (entry.id === channel.id ? { ...entry, favorite } : entry)) });
    api.setChannelFavorite(channel.id, favorite).catch(caught => { setError((caught as Error).message); void load(); });
  };
  const showFavorites = (on: boolean) => {
    setFavoritesOnly(on);
    localStorage.setItem('kino.guideFavorites', on ? '1' : '0');
  };
  const hasFavorites = guide.channels.some(channel => channel.favorite);
  const shown = favoritesOnly && hasFavorites ? guide.channels.filter(channel => channel.favorite) : guide.channels;
  const slots = Array.from({ length: GUIDE_HOURS * 2 }, (_, index) => from + index * SLOT_MS);
  const width = GUIDE_HOURS * 60 * PX_PER_MIN;
  const x = (time: number) => Math.max(0, Math.min(width, ((time - from) / 60_000) * PX_PER_MIN));

  return (
    <>
      <div className="guide-toolbar">
        <div className="status-line">
          <button disabled={offset <= 0} onClick={() => setOffset(offset - 1)} aria-label="Earlier"><Icon name="back" size={16} /></button>
          <button disabled={offset === 0} onClick={() => setOffset(0)}>Now</button>
          <button disabled={offset >= 14} onClick={() => setOffset(offset + 1)} aria-label="Later"><Icon name="forward" size={16} /></button>
          <span className="muted">{day(from)}, {clock(from)} – {clock(from + GUIDE_HOURS * 3600_000)}</span>
          <div className="segmented" role="radiogroup" aria-label="Channels">
            <button role="radio" aria-checked={!favoritesOnly || !hasFavorites} className={!favoritesOnly || !hasFavorites ? 'active' : ''} onClick={() => showFavorites(false)}>All</button>
            <button role="radio" aria-checked={favoritesOnly && hasFavorites} className={favoritesOnly && hasFavorites ? 'active' : ''} disabled={!hasFavorites} title={hasFavorites ? undefined : 'Star channels to list them here'} onClick={() => showFavorites(true)}>Favorites</button>
          </div>
        </div>
        <form className="guide-search" onSubmit={search} role="search">
          <input value={query} onChange={event => { setQuery(event.target.value); if (!event.target.value) setResults(null); }} placeholder="Search the guide" aria-label="Search the guide" />
        </form>
      </div>
      {error && <p className="error">{error}</p>}

      {results ? (
        <div className="guide-results">
          {!results.length && <p className="muted">Nothing coming up matches “{query}”.</p>}
          {results.map(program => {
            const channel = channels.get(program.channelId);
            return (
              <button key={`${program.channelId}-${program.start}`} className="guide-result" onClick={() => setSelected(program)}>
                <span className="muted">{day(program.start)} {clock(program.start)}</span>
                <strong>{program.title}</strong>
                <span className="muted">{episodeLabel(program)}</span>
                {channel && <ChannelBadge channel={channel} />}
                {program.recordingId && <Icon name="record" size={12} className="rec-dot" />}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="guide" role="grid" aria-label="TV guide">
          <div className="guide-row guide-times" role="row">
            <div className="guide-channel" />
            <div className="guide-track" style={{ width }}>
              {slots.map(slot => <span key={slot} style={{ left: x(slot) }}>{clock(slot)}</span>)}
              {now >= from && now < from + GUIDE_HOURS * 3600_000 && <i className="guide-now" style={{ left: x(now) }} />}
            </div>
          </div>
          {shown.map(channel => (
            <div className="guide-row" role="row" key={channel.id}>
              <div className="guide-channel">
                <button className="guide-watch" onClick={() => navigate(`/live/watch/${channel.id}`)} title={`Watch ${channel.name}`}>
                  <ChannelBadge channel={channel} />
                </button>
                <button className={`guide-star${channel.favorite ? ' on' : ''}`} onClick={() => toggleFavorite(channel)} aria-pressed={!!channel.favorite} title={channel.favorite ? 'Remove from favorites' : 'Add to favorites'}>
                  <Icon name="heart" size={14} />
                </button>
              </div>
              <div className="guide-track" style={{ width }}>
                {(byChannel.get(channel.id) ?? []).map(program => {
                  const left = x(program.start);
                  const onAir = program.start <= now && program.end > now;
                  return (
                    <button key={program.start} className={`guide-program${onAir ? ' on-air' : ''}`} style={{ left, width: Math.max(4, x(program.end) - left - 2) }} onClick={() => setSelected(program)}>
                      <strong>{program.recordingId && <Icon name="record" size={9} className="rec-dot" />}{program.title}</strong>
                      <span>{episodeLabel(program) || clock(program.start)}</span>
                    </button>
                  );
                })}
                {!byChannel.get(channel.id)?.length && <span className="guide-empty">No guide information</span>}
                {now >= from && now < from + GUIDE_HOURS * 3600_000 && <i className="guide-now" style={{ left: x(now) }} />}
              </div>
            </div>
          ))}
        </div>
      )}

      {selected && <ProgramSheet program={selected} channel={channels.get(selected.channelId) ?? null} onClose={() => setSelected(null)} onChanged={() => { setSelected(null); void load(); }} />}
    </>
  );
}

function ProgramSheet({ program, channel, onClose, onChanged }: { program: LiveProgram; channel: LiveChannel | null; onClose: () => void; onChanged: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  const onAir = program.start <= now && program.end > now;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onChanged();
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(false);
    }
  };
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal program-sheet" role="dialog" aria-label={program.title} onClick={event => event.stopPropagation()}>
        <button className="icon-button modal-close" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        {channel && <ChannelBadge channel={channel} />}
        <h2>{program.title}</h2>
        <p className="muted">
          {[day(program.start), span(program), episodeLabel(program), program.category].filter(Boolean).join(' · ')}
          {program.isNew && <span className="tag">New</span>}
        </p>
        {program.description && <p>{program.description}</p>}
        <div className="status-line wrap">
          {onAir && <button className="primary" onClick={() => navigate(`/live/watch/${program.channelId}`)}><Icon name="play" size={14} /> Watch</button>}
          {program.recordingId ? (
            <button disabled={busy} onClick={() => act(() => api.removeRecording(program.recordingId!))}>Don't record</button>
          ) : (
            <>
              <button disabled={busy} onClick={() => act(() => api.record(program.channelId, program.start))}><Icon name="record" size={12} className="rec-dot" /> Record</button>
              <button disabled={busy} onClick={() => act(() => api.record(program.channelId, program.start, { newOnly: false, anyChannel: false }))}>Record series</button>
              <button disabled={busy} onClick={() => act(() => api.record(program.channelId, program.start, { newOnly: true, anyChannel: false }))}>New episodes only</button>
            </>
          )}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </div>
  );
}

// ---- Recordings ------------------------------------------------------------------------

/** Choices for how early a series starts and how late it ends, in minutes. */
const PADDING = [0, 1, 2, 5, 10, 15, 30, 60];
/** Choices for how many recordings a series keeps (0: all). */
const KEEP = [0, 1, 3, 5, 10, 20];

const STATUS_LABELS: Record<LiveRecording['status'], string> = { scheduled: 'Scheduled', recording: 'Recording', done: 'Recorded', failed: 'Failed', cancelled: 'Cancelled' };

function Recordings() {
  const [data, setData] = useState<{ recordings: LiveRecording[]; rules: LiveRule[] } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api.recordings().then(setData, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  const act = (work: () => Promise<unknown>) => work().then(load, caught => setError((caught as Error).message));

  if (!data) return error ? <p className="error">{error}</p> : <div className="spinner" />;
  const upcoming = data.recordings.filter(recording => recording.status === 'scheduled' || recording.status === 'recording');
  const finished = data.recordings.filter(recording => recording.status === 'done' || recording.status === 'failed');
  const size = (bytes: number | null) => (bytes ? `${(bytes / 1073741824).toFixed(bytes > 1073741824 * 10 ? 0 : 1)} GB` : '');

  const row = (recording: LiveRecording) => (
    <tr key={recording.id}>
      <td>
        <strong>{recording.title}</strong>
        {episodeLabel(recording) && <div className="muted small">{episodeLabel(recording)}</div>}
        {recording.error && <div className="error small">{recording.error}</div>}
      </td>
      <td>{day(recording.start)}<div className="muted small">{span(recording)}</div></td>
      <td>{recording.channelName}</td>
      <td>{recording.status === 'recording' ? <span className="status on"><Icon name="record" size={9} className="rec-dot" /> Recording</span> : STATUS_LABELS[recording.status]}{recording.watched && <div className="muted small">Watched</div>}{recording.size ? <div className="muted small">{size(recording.size)}</div> : null}</td>
      <td className="right">
        <span className="text-actions">
          {(recording.status === 'done' || recording.status === 'recording') && <button className="link-button" onClick={() => navigate(`/live/recording/${recording.id}`)}>Play</button>}
          {recording.status === 'done' && <a className="link-button" href={`/api/live/recordings/${recording.id}/file`} download>Download</a>}
          {recording.status === 'done' && !recording.watched && <button className="link-button" onClick={() => void act(() => api.markRecordingWatched(recording.id))}>Mark watched</button>}
          <button className="link-button danger" onClick={() => {
            const ask = recording.status === 'scheduled' ? null : recording.status === 'recording' ? `Stop recording ${recording.title}? What's recorded so far is kept.` : `Delete the recording of ${recording.title}? The file is deleted too.`;
            if (!ask || confirm(ask)) void act(() => api.removeRecording(recording.id));
          }}>{recording.status === 'scheduled' ? 'Cancel' : recording.status === 'recording' ? 'Stop' : 'Delete'}</button>
        </span>
      </td>
    </tr>
  );
  const table = (rows: LiveRecording[], empty: string) => (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Program</th><th>When</th><th>Channel</th><th>Status</th><th /></tr></thead>
        <tbody>{rows.length ? rows.map(row) : <tr><td colSpan={5} className="muted">{empty}</td></tr>}</tbody>
      </table>
    </div>
  );

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      <section className="sheet">
        <div className="sheet-head"><h2>Coming up</h2></div>
        {table(upcoming, 'Nothing scheduled. Pick a program in the guide to record it.')}
      </section>
      <section className="sheet">
        <div className="sheet-head"><h2>Series</h2></div>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Title</th><th>Channel</th><th>Episodes</th><th>Padding</th><th>Keep</th><th className="num">Coming up</th><th /></tr></thead>
            <tbody>
              {!data.rules.length && <tr><td colSpan={7} className="muted">No series. Use “Record series” on a program to record every episode.</td></tr>}
              {data.rules.map(rule => (
                <tr key={rule.id}>
                  <td><strong>{rule.title}</strong></td>
                  <td>{rule.channelName ?? 'Any channel'}</td>
                  <td>{rule.newOnly ? 'New only' : 'All'}</td>
                  <td>
                    <span className="rule-padding">
                      <label>Start <select value={rule.startEarly} onChange={event => void act(() => api.updateRule(rule.id, { startEarly: Number(event.target.value) }))} aria-label={`Start ${rule.title} early`}>{PADDING.map(minutes => <option key={minutes} value={minutes}>{minutes ? `${minutes} min early` : 'on time'}</option>)}</select></label>
                      <label>End <select value={rule.endLate} onChange={event => void act(() => api.updateRule(rule.id, { endLate: Number(event.target.value) }))} aria-label={`End ${rule.title} late`}>{PADDING.map(minutes => <option key={minutes} value={minutes}>{minutes ? `${minutes} min late` : 'on time'}</option>)}</select></label>
                    </span>
                  </td>
                  <td>
                    <span className="rule-padding">
                      <select value={rule.keep ?? 0} onChange={event => void act(() => api.updateRule(rule.id, { keep: Number(event.target.value) || null }))} aria-label={`How many ${rule.title} recordings to keep`}>{KEEP.map(count => <option key={count} value={count}>{count ? `Newest ${count}` : 'All'}</option>)}</select>
                      <label className="check"><input type="checkbox" checked={rule.deleteWatched} onChange={event => void act(() => api.updateRule(rule.id, { deleteWatched: event.target.checked }))} /> Delete once watched</label>
                    </span>
                  </td>
                  <td className="num">{rule.upcoming}</td>
                  <td className="right"><button className="link-button danger" onClick={() => confirm(`Stop recording ${rule.title}? Scheduled episodes are cancelled; recorded ones stay.`) && void act(() => api.removeRule(rule.id))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="sheet">
        <div className="sheet-head"><h2>Recorded</h2></div>
        {table(finished, 'No recordings yet.')}
      </section>
    </div>
  );
}

// ---- The player ---------------------------------------------------------------------------

/** Plays a channel (`channelId`) or a recording (`recordingId`). Up and down change channel. */
export function LivePlayer({ channelId, recordingId }: { channelId?: number; recordingId?: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const hls = useRef<Hls | null>(null);
  const [channels, setChannels] = useState<LiveChannel[]>([]);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(true);
  const [recording, setRecording] = useState<LiveRecording | null>(null);
  // A recording played to its last tenth counts as watched, for series that delete what's been watched.
  const watchedSent = useRef(false);
  const markWatched = () => {
    const element = video.current;
    if (!recordingId || watchedSent.current || !element || !recording || recording.status !== 'done') return;
    const length = (recording.end - recording.start) / 1000;
    if (length > 0 && element.currentTime >= length * 0.9) {
      watchedSent.current = true;
      api.markRecordingWatched(recordingId).catch(() => {});
    }
  };
  const [showInfo, setShowInfo] = useState(true);
  const channel = channels.find(entry => entry.id === channelId) ?? null;

  useEffect(() => {
    if (channelId) rememberChannel(channelId);
    if (channelId) api.liveChannels().then(setChannels, () => {});
    if (recordingId) api.recordings().then(data => setRecording(data.recordings.find(entry => entry.id === recordingId) ?? null), () => {});
  }, [channelId, recordingId]);

  useEffect(() => {
    let cancelled = false;
    let sessionId: string | null = null;
    setError('');
    setStarting(true);
    setShowInfo(true);
    const start = channelId ? api.watchChannel(channelId) : api.playRecording(recordingId!);
    start.then(
      async session => {
        sessionId = session.sessionId;
        if (cancelled) return void api.stopLiveSession(session.sessionId).catch(() => {});
        const element = video.current!;
        if (detectCapabilities().nativeHls) {
          element.src = session.playlist;
        } else {
          const { default: HlsClass } = await import('hls.js');
          if (cancelled) return;
          // Sit four 2-second segments behind the newest, so a late one from the tuner doesn't stall playback.
          const instance = new HlsClass({ liveSyncDurationCount: 4, liveMaxLatencyDurationCount: 12, lowLatencyMode: false, backBufferLength: 30, xhrSetup: xhr => { xhr.withCredentials = true; } });
          // A hiccup from the tuner shouldn't end playback: try to pick up again once before giving up.
          let recovered = 0;
          instance.on(HlsClass.Events.FRAG_BUFFERED, () => { recovered = 0; });
          instance.on(HlsClass.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;
            if (recovered++ < 2 && data.type === HlsClass.ErrorTypes.MEDIA_ERROR) instance.recoverMediaError();
            else if (recovered <= 2 && data.type === HlsClass.ErrorTypes.NETWORK_ERROR) instance.startLoad();
            else setError(`Playback stopped: ${data.details}.`);
          });
          instance.loadSource(session.playlist);
          instance.attachMedia(element);
          hls.current = instance;
        }
        element.play().catch(() => {});
      },
      caught => !cancelled && setError((caught as Error).message),
    );
    const timer = window.setTimeout(() => setShowInfo(false), 6000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      hls.current?.destroy();
      hls.current = null;
      video.current?.removeAttribute('src');
      if (sessionId) void api.stopLiveSession(sessionId).catch(() => {});
    };
  }, [channelId, recordingId]);

  const zap = useCallback((step: number) => {
    if (!channel || channels.length < 2) return;
    const index = channels.indexOf(channel);
    navigate(`/live/watch/${channels[(index + step + channels.length) % channels.length]!.id}`, true);
  }, [channel, channels]);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      const element = video.current;
      // A remote's channel buttons zap like the arrows; OK and play/pause pause.
      if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'ChannelUp') { event.preventDefault(); zap(-1); }
      else if (event.key === 'ArrowDown' || event.key === 'PageDown' || event.key === 'ChannelDown') { event.preventDefault(); zap(1); }
      else if (element && (event.key === 'MediaPlayPause' || (event.key === 'MediaPlay' && element.paused) || (event.key === 'MediaPause' && !element.paused) || (event.key === 'Enter' && tvMode() && (document.activeElement === document.body || document.activeElement === element)))) {
        event.preventDefault();
        setShowInfo(true);
        void (element.paused ? element.play() : element.pause());
      } else if (event.key === 'MediaStop') navigate(recordingId ? '/live/recordings' : '/live');
      else if (event.key === 'Escape') navigate(recordingId ? '/live/recordings' : '/live');
      else if (event.key === 'i') setShowInfo(shown => !shown);
      else if (event.key === 'f') void (document.fullscreenElement ? document.exitFullscreen() : video.current?.parentElement?.requestFullscreen());
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [zap, recordingId]);

  const program = channel?.now ?? null;
  return (
    <div className="player live-player show-controls" onMouseMove={() => setShowInfo(true)}>
      <video ref={video} className="player-video" playsInline controls onPlaying={() => setStarting(false)} onWaiting={() => setStarting(true)} onTimeUpdate={markWatched} />
      {starting && !error && <div className="player-center"><div className="spinner" /></div>}
      {error && <div className="player-center live-error"><p>{error}</p><button onClick={() => navigate(recordingId ? '/live/recordings' : '/live')}>Back to the guide</button></div>}
      <div className={`live-top${showInfo ? '' : ' hidden'}`}>
        <button className="icon-button" aria-label="Back" onClick={() => navigate(recordingId ? '/live/recordings' : '/live')}><Icon name="back" /></button>
        <div className="live-info">
          {channel && <ChannelBadge channel={channel} />}
          {program && <><strong>{program.title}</strong><span>{[span(program), episodeLabel(program)].filter(Boolean).join(' · ')}</span></>}
          {recording && <><strong>{recording.title}</strong><span>{[recording.channelName, `${day(recording.start)} ${clock(recording.start)}`, episodeLabel(recording)].filter(Boolean).join(' · ')}</span></>}
          {channel?.next && <span className="muted">Next: {clock(channel.next.start)} {channel.next.title}</span>}
        </div>
        {channel && channels.length > 1 && (
          <span className="live-zap">
            <button className="icon-button" aria-label="Previous channel" onClick={() => zap(-1)}><Icon name="up" /></button>
            <button className="icon-button" aria-label="Next channel" onClick={() => zap(1)}><Icon name="down" /></button>
          </span>
        )}
      </div>
    </div>
  );
}
