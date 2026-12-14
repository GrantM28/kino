/**
 * The admin dashboard: what the server is doing right now (scans, artwork
 * lookups, intro detection, thumbnails, conversions), who is watching, and
 * how each library is doing. Refreshes every two seconds while open.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, clock, type Dashboard, type LibraryKind, type LibraryTask } from '../../api';
import { Icon } from '../../components/Icon';
import { Link } from '../../router';
import { EVENT_LABELS, KIND_LABELS } from './Admin';

const REFRESH_MS = 2000;

function bytes(size: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}

function ago(at: number | null): string {
  if (!at) return 'never';
  const ms = Date.now() - at;
  if (ms < 60_000) return 'just now';
  return `${duration(ms)} ago`;
}

const count = (value: number) => value.toLocaleString();

/** A task's rate and time left, from how far it got since it started. */
function estimate(task: LibraryTask): { perMinute: number; remainingMs: number } | null {
  const elapsed = Date.now() - task.startedAt;
  if (task.done < 3 || elapsed < 5000 || !task.total) return null;
  const perMs = task.done / elapsed;
  return { perMinute: perMs * 60_000, remainingMs: (task.total - task.done) / perMs };
}

function Progress({ done, total }: { done: number; total: number }) {
  const percent = total ? Math.min(100, (done / total) * 100) : 0;
  return (
    <div className="dash-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="dash-stat">
      <span className="dash-stat-value">{value}</span>
      <span className="dash-stat-label">{label}</span>
      {note && <span className="dash-stat-note">{note}</span>}
    </div>
  );
}

function Card({ title, icon, aside, children, wide }: { title: string; icon: Parameters<typeof Icon>[0]['name']; aside?: React.ReactNode; children: React.ReactNode; wide?: boolean }) {
  return (
    <section className={wide ? 'dash-card wide' : 'dash-card'}>
      <header>
        <h2><Icon name={icon} size={16} /> {title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Activity({ data }: { data: Dashboard }) {
  const { task, waitingScans, waitingLookups, retrying, intros, thumbnails, conversions } = data.activity;
  const eta = task ? estimate(task) : null;
  const idle = !task && !waitingScans.length && !waitingLookups.length && !intros.current && !intros.queued && !thumbnails.current && !thumbnails.queued && !conversions;
  return (
    <Card title="What the server is doing" icon="activity" wide>
      {idle && <p className="muted">Nothing right now. Libraries are up to date.</p>}
      {task && (
        <div className="dash-task">
          <div className="dash-task-head">
            <strong>{task.phase === 'scan' ? `Scanning ${task.library}` : task.phase === 'covers' ? `Finding album covers in ${task.library}` : `Finding artwork and details for ${task.library}`}</strong>
            <span className="mono">{task.total ? `${count(task.done)} / ${count(task.total)}` : 'starting…'}</span>
          </div>
          <Progress done={task.done} total={task.total} />
          <div className="muted small dash-task-meta">
            {task.current && <span className="dash-current" title={task.current}>{task.phase === 'scan' ? 'Reading' : task.phase === 'covers' ? 'Cover for' : 'Looking up'} {task.current}</span>}
            <span>
              {eta ? `${eta.perMinute >= 10 ? Math.round(eta.perMinute) : eta.perMinute.toFixed(1)} a minute · about ${duration(eta.remainingMs)} left` : `Running for ${duration(Date.now() - task.startedAt)}`}
            </span>
          </div>
        </div>
      )}
      <ul className="dash-queue">
        {waitingScans.map(name => <li key={`scan-${name}`}><span className="pill">Waiting</span> Scan {name}</li>)}
        {waitingLookups.map(name => <li key={`lookup-${name}`}><span className="pill">Waiting</span> Artwork and details for {name}</li>)}
        {retrying.map(name => <li key={`retry-${name}`}><span className="pill">Retry soon</span> {name}: a source was busy, so some titles will be tried again in a few minutes</li>)}
        {(intros.current || intros.queued > 0) && (
          <li><span className="pill">{intros.paused ? 'Paused' : intros.current ? 'Running' : 'Waiting'}</span> Finding intros{intros.current ? `: ${intros.current.show}, season ${intros.current.season}` : ''}{intros.queued ? ` · ${count(intros.queued)} seasons queued` : ''}{intros.paused ? ' · paused while someone watches' : ''}</li>
        )}
        {(thumbnails.current !== null || thumbnails.queued > 0) && (
          <li><span className="pill">{thumbnails.current !== null ? 'Running' : 'Waiting'}</span> Making seek-bar thumbnails{thumbnails.queued ? ` · ${count(thumbnails.queued)} queued` : ''}</li>
        )}
        {conversions > 0 && <li><span className="pill">Running</span> Converting video for {conversions === 1 ? 'one viewer' : `${conversions} viewers`}</li>}
      </ul>
    </Card>
  );
}

type Viewer = Dashboard['playing'][number];

function NowPlaying({ data }: { data: Dashboard }) {
  return (
    <Card title="Now playing" icon="play" aside={<span className="muted small">{data.playing.length ? `${data.playing.length} watching` : ''}</span>}>
      {!data.playing.length && <p className="muted">Nobody is watching.</p>}
      <ul className="dash-list now-playing">
        {data.playing.map(viewer => <ViewerRow key={viewer.player ?? `${viewer.username}-${viewer.itemId}`} viewer={viewer} />)}
      </ul>
    </Card>
  );
}

/** One player in Now playing: what, who, where from, how it's streaming, and an admin's stop and message. */
function ViewerRow({ viewer }: { viewer: Viewer }) {
  const [action, setAction] = useState<'stop' | 'message' | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!viewer.player || !action) return;
    setBusy(true);
    setResult('');
    try {
      await api.controlPlayer(viewer.player, action, text);
      setResult(action === 'stop' ? 'Stopping: it ends within 10 seconds.' : 'Sent: it shows within 10 seconds.');
      setAction(null);
      setText('');
    } catch (caught) {
      setResult((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const tooOld = 'That device runs an older Kino page. Reloading it there lets you control it.';
  return (
    <li>
      <div className="dash-list-main">
        <Link to={`/item/${viewer.itemId}`}><strong>{viewer.title}</strong></Link>
        <span className="muted small">{viewer.username} · {viewer.client} · {viewer.address}</span>
        <span className="muted small">
          {viewer.stopping ? 'Stopping…' : viewer.paused ? 'Paused' : 'Playing'} · {clock(viewer.position)}{viewer.duration ? ` / ${clock(viewer.duration)}` : ''}
        </span>
        {viewer.duration ? <Progress done={viewer.position} total={viewer.duration} /> : null}
        {action && (
          <form className="viewer-form" onSubmit={event => void send(event)}>
            <input
              value={text}
              onChange={event => setText(event.target.value)}
              maxLength={300}
              placeholder={action === 'stop' ? `Why, for ${viewer.username} (optional)` : `Message to ${viewer.username}`}
              aria-label={action === 'stop' ? 'Reason for stopping' : 'Message'}
              autoFocus
              required={action === 'message'}
            />
            <button type="submit" className={action === 'stop' ? 'danger' : 'primary'} disabled={busy}>{action === 'stop' ? 'Stop playback' : 'Send'}</button>
            <button type="button" onClick={() => { setAction(null); setText(''); }}>Cancel</button>
          </form>
        )}
        {result && <span className="small muted" role="status">{result}</span>}
      </div>
      <div className="viewer-side">
        <span className={`pill ${viewer.method === 'direct' ? 'good' : ''}`} title={viewer.reasons.join('; ')}>
          {viewer.method === 'direct' ? 'Direct play' : viewer.method === 'remux' ? 'Remuxing' : `Converting${viewer.quality ? ` · ${viewer.quality}` : ''}`}
        </span>
        {!action && (
          <div className="viewer-actions">
            <button className="link-button" disabled={!viewer.player || viewer.stopping} title={viewer.player ? `Show ${viewer.username} a message` : tooOld} onClick={() => { setAction('message'); setResult(''); }}>
              Message
            </button>
            <button className="link-button danger" disabled={!viewer.player || viewer.stopping} title={viewer.player ? `Stop ${viewer.username}'s playback` : tooOld} onClick={() => { setAction('stop'); setResult(''); }}>
              Stop
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

function Libraries({ data }: { data: Dashboard }) {
  const totals = data.libraries.reduce((sum, library) => ({ titles: sum.titles + library.titles, episodes: sum.episodes + library.episodes, bytes: sum.bytes + library.bytes, hours: sum.hours + library.hours }), { titles: 0, episodes: 0, bytes: 0, hours: 0 });
  return (
    <Card title="Libraries" icon="library" wide aside={<Link to="/settings/libraries" className="text-link small">Manage</Link>}>
      <div className="dash-stats">
        <Stat label="Titles" value={count(totals.titles)} />
        <Stat label="Episodes" value={count(totals.episodes)} />
        <Stat label="On disk" value={bytes(totals.bytes)} />
        <Stat label="To watch" value={`${count(totals.hours)} h`} />
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Library</th><th className="num">Titles</th><th className="num">Size</th><th>Artwork and details</th><th>Last scan</th></tr></thead>
          <tbody>
            {!data.libraries.length && <tr><td colSpan={5} className="muted">No libraries yet. <Link to="/settings/libraries" className="text-link">Add one</Link>.</td></tr>}
            {data.libraries.map(library => {
              const found = library.titles - library.waitingForLookup;
              return (
                <tr key={library.id}>
                  <td><strong>{library.name}</strong> <span className="muted small">{KIND_LABELS[library.kind as LibraryKind] ?? library.kind}</span></td>
                  <td className="num">{count(library.titles)}{library.kind === 'shows' ? <span className="muted small"> · {count(library.episodes)} ep.</span> : library.kind === 'music' ? <span className="muted small"> · {count(library.episodes)} tracks</span> : null}</td>
                  <td className="num">{bytes(library.bytes)}</td>
                  <td>
                    <div className="dash-lookup">
                      <Progress done={found} total={library.titles} />
                      <span className="small">
                        {library.waitingForLookup ? `${count(library.waitingForLookup)} waiting` : 'All looked up'}
                        {library.unmatched ? <span className="muted"> · {count(library.unmatched)} not found</span> : null}
                        {library.missingPosters ? <span className="muted"> · {count(library.missingPosters)} without a poster</span> : null}
                      </span>
                    </div>
                  </td>
                  <td>
                    {library.busy ? <span className="status on">Working</span> : ago(library.lastScanAt)}
                    {library.lastResult?.error && <div className="error small">{library.lastResult.error}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.libraries.some(library => library.unmatched) && (
        <p className="muted small">"Not found" titles matched no source. Open one and use <strong>Fix match</strong>, or check how its folder is named.</p>
      )}
    </Card>
  );
}

function Users({ data }: { data: Dashboard }) {
  return (
    <Card title="Users" icon="users" aside={<Link to="/settings/users" className="text-link small">Manage</Link>}>
      <ul className="dash-list">
        {data.users.map(user => (
          <li key={user.id}>
            <div className="dash-list-main">
              <strong>{user.username}</strong>
              <span className="muted small">Seen {ago(user.lastSeenAt)} · {count(user.watched)} watched</span>
            </div>
            <span>
              {user.isAdmin && <span className="pill">Admin</span>}
              {user.twoFactor && <span className="pill good">2-step</span>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Server({ data }: { data: Dashboard }) {
  return (
    <Card title="Server" icon="settings" aside={<Link to="/settings/activity" className="text-link small">Details</Link>}>
      <div className="dash-stats">
        <Stat label="Version" value={data.server.version ?? '—'} />
        <Stat label="Up for" value={duration(Date.now() - data.server.startedAt)} />
        <Stat label="Memory" value={data.server.memory ? bytes(data.server.memory) : '—'} />
      </div>
      <p className="muted small">Node {data.server.node} · {data.server.platform}</p>
    </Card>
  );
}

function Events({ data }: { data: Dashboard }) {
  return (
    <Card title="Recent events" icon="shield" aside={<Link to="/settings/log" className="text-link small">All</Link>}>
      {!data.events.length && <p className="muted">None yet.</p>}
      <ul className="dash-list">
        {data.events.map(event => (
          <li key={event.id}>
            <div className="dash-list-main">
              <span>{EVENT_LABELS[event.type] ?? event.type}{event.username ? ` · ${event.username}` : ''}</span>
              <span className="muted small">{ago(event.at)}{event.ip ? ` · ${event.ip}` : ''}</span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function DashboardSettings() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const timer = useRef(0);
  useEffect(() => {
    let stopped = false;
    const load = () => {
      // Hidden tabs don't need live numbers; catch up when shown again.
      if (document.hidden) {
        timer.current = window.setTimeout(load, REFRESH_MS);
        return;
      }
      api.dashboard().then(
        next => {
          if (stopped) return;
          setData(next);
          setError('');
          timer.current = window.setTimeout(load, REFRESH_MS);
        },
        caught => {
          if (stopped) return;
          setError((caught as Error).message);
          timer.current = window.setTimeout(load, REFRESH_MS * 3);
        },
      );
    };
    load();
    return () => {
      stopped = true;
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!data) return error ? <p className="error">{error}</p> : <div className="spinner" />;
  return (
    <div className="dashboard">
      {error && <p className="error small">Couldn't refresh: {error}</p>}
      <Activity data={data} />
      <NowPlaying data={data} />
      <Users data={data} />
      <Server data={data} />
      <Libraries data={data} />
      <Events data={data} />
    </div>
  );
}
