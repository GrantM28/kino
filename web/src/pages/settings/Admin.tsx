/** Server settings for admins: libraries, users, live activity, and the security log. */
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { type Activity, api, clock, type Library, type SecurityEvent, type User } from '../../api';
import { Icon } from '../../components/Icon';
import { LIBRARIES_CHANGED } from '../../components/NavBar';

export function LibrarySettings({ metadataEnabled }: { metadataEnabled: boolean }) {
  const [libraries, setLibraries] = useState<Library[] | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'movies' | 'shows'>('movies');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => api.libraries().then(setLibraries, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!libraries?.some(library => library.scanning)) return;
    const timer = window.setTimeout(() => void load(), 2000);
    return () => window.clearTimeout(timer);
  }, [libraries, load]);

  const act = async (action: () => Promise<unknown>, changed = false) => {
    setError('');
    try {
      await action();
      if (changed) window.dispatchEvent(new Event(LIBRARIES_CHANGED));
      await load();
    } catch (caught) {
      setError((caught as Error).message);
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => {
      await api.addLibrary(name, kind, path);
      setName('');
      setPath('');
    }, true);
  };

  return (
    <section className="panel">
      <h2>Libraries</h2>
      {!metadataEnabled && (
        <p className="notice">
          Posters and descriptions come from TMDB. Set the <code>TMDB_API_KEY</code> environment variable (free at themoviedb.org) and restart Kino to turn them on. Until then, Kino uses any <code>poster.jpg</code> it finds beside your files.
        </p>
      )}
      {libraries?.length === 0 && <p className="muted">No libraries yet. Add your first one below.</p>}
      <ul className="library-list">
        {libraries?.map(library => (
          <li key={library.id}>
            <div className="library-head">
              <span className="library-icon"><Icon name={library.kind === 'shows' ? 'tv' : 'film'} size={22} /></span>
              <div className="grow">
                <strong>{library.name}</strong>
                <div className="muted small"><code>{library.path}</code></div>
                <div className="muted small">{library.itemCount} titles · {library.scanning ? 'Scanning…' : library.last_scan_at ? `Scanned ${new Date(library.last_scan_at).toLocaleString()}` : 'Not scanned yet'}</div>
              </div>
              <div className="actions">
                <button disabled={library.scanning} onClick={() => act(() => api.scanLibrary(library.id))}><Icon name="refresh" size={16} /> Scan</button>
                <button disabled={library.scanning} onClick={() => act(() => api.refreshMetadata(library.id))}>Refresh artwork</button>
                <button className="danger" onClick={() => confirm(`Remove ${library.name}? Your files stay on disk; Kino forgets them and their watch history.`) && act(() => api.removeLibrary(library.id), true)}>
                  <Icon name="trash" size={16} /> Remove
                </button>
              </div>
            </div>
            {library.lastResult?.error && <p className="error small">{library.lastResult.error}</p>}
            {!!library.lastResult?.skipped.length && (
              <details className="small">
                <summary>{library.lastResult.skipped.length} file(s) skipped in the last scan</summary>
                <ul>{library.lastResult.skipped.slice(0, 50).map(skipped => <li key={skipped}><code>{skipped}</code></li>)}</ul>
              </details>
            )}
          </li>
        ))}
      </ul>
      <form className="inline-form" onSubmit={add}>
        <h3>Add a library</h3>
        <div className="form-row">
          <label>Name<input value={name} onChange={event => setName(event.target.value)} placeholder="Movies" required maxLength={64} /></label>
          <label>Type
            <select value={kind} onChange={event => setKind(event.target.value as 'movies' | 'shows')}>
              <option value="movies">Movies</option>
              <option value="shows">TV Shows</option>
            </select>
          </label>
          <label className="grow">Folder (as the server sees it)<input value={path} onChange={event => setPath(event.target.value)} placeholder="/media/movies" required /></label>
          <button className="primary"><Icon name="plus" size={16} /> Add</button>
        </div>
        <p className="muted small">
          {kind === 'movies' ? 'Movies: one file per movie, ideally in its own folder, like Movie Name (2010)/Movie Name (2010).mkv.' : 'TV: one folder per show, with episodes named like Show - S01E02.mkv (season folders optional).'}
        </p>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function UserRow({ user, me, onChanged, onError }: { user: User; me: User; onChanged: () => void; onError: (message: string) => void }) {
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState('');
  const act = (action: () => Promise<unknown>) => void action().then(onChanged, caught => onError((caught as Error).message));
  const isMe = user.id === me.id;
  return (
    <li>
      <div className="user-line">
        <span className="avatar small">{user.username.slice(0, 1).toUpperCase()}</span>
        <span className="grow">
          <strong>{user.username}</strong>{isMe && <span className="muted"> (you)</span>}
          <span className="pills">
            {user.isAdmin && <span className="pill">Admin</span>}
            {user.twoFactor && <span className="pill good">2FA</span>}
          </span>
        </span>
        {!isMe && (
          <div className="actions">
            <button className="small" onClick={() => act(() => api.updateUser(user.id, { isAdmin: !user.isAdmin }))}>{user.isAdmin ? 'Make member' : 'Make admin'}</button>
            <button className="small" onClick={() => setResetting(!resetting)}>Reset password</button>
            {user.twoFactor && <button className="small" onClick={() => confirm(`Turn off two-step verification for ${user.username}? Do this only if they lost their phone and recovery codes.`) && act(() => api.updateUser(user.id, { resetTwoFactor: true }))}>Reset 2FA</button>}
            <button className="small" onClick={() => act(() => api.signOutUser(user.id))}>Sign out</button>
            <button className="small danger" onClick={() => confirm(`Delete ${user.username} and their watch history?`) && act(() => api.removeUser(user.id))}>Delete</button>
          </div>
        )}
      </div>
      {resetting && (
        <form className="form-row" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          act(async () => {
            await api.updateUser(user.id, { password });
            setPassword('');
            setResetting(false);
          });
        }}>
          <label className="grow">New password for {user.username}<input type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={10} required autoComplete="new-password" /></label>
          <button className="primary">Set password</button>
        </form>
      )}
    </li>
  );
}

export function UserSettings({ me }: { me: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api.users().then(setUsers, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    api.addUser(username, password, isAdmin).then(
      () => {
        setUsername('');
        setPassword('');
        setIsAdmin(false);
        void load();
      },
      caught => setError((caught as Error).message),
    );
  };

  return (
    <section className="panel">
      <h2>Users</h2>
      <ul className="user-list">{users.map(user => <UserRow key={user.id} user={user} me={me} onChanged={() => void load()} onError={setError} />)}</ul>
      <form className="inline-form" onSubmit={add}>
        <h3>Add a user</h3>
        <div className="form-row">
          <label>Username<input value={username} onChange={event => setUsername(event.target.value)} required maxLength={32} autoComplete="off" /></label>
          <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={10} autoComplete="new-password" /></label>
          <label className="check"><input type="checkbox" checked={isAdmin} onChange={event => setIsAdmin(event.target.checked)} /> Admin</label>
          <button className="primary"><Icon name="plus" size={16} /> Add</button>
        </div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function ActivitySettings() {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let timer = 0;
    const load = () => api.activity().then(
      next => {
        setActivity(next);
        timer = window.setTimeout(load, 3000);
      },
      caught => setError((caught as Error).message),
    );
    void load();
    return () => window.clearTimeout(timer);
  }, []);
  if (error) return <p className="error">{error}</p>;
  if (!activity) return <div className="spinner" />;
  const encoder = activity.encoder;
  return (
    <>
      <section className="panel">
        <h2>Video conversion</h2>
        {!encoder ? <p className="muted">Checking ffmpeg…</p> : !encoder.ffmpeg ? (
          <p className="notice">ffmpeg wasn't found, so files a browser can't play directly won't play. The Docker image includes it; outside Docker, install ffmpeg or set <code>FFMPEG_PATH</code>.</p>
        ) : (
          <div className="stat-grid">
            <div className="stat"><span className="muted small">Encoder</span><strong>{encoder.encoder ?? 'None'}</strong></div>
            <div className="stat"><span className="muted small">Hardware acceleration</span><strong>{encoder.hardware ? 'On (GPU)' : 'Off (CPU)'}</strong></div>
            <div className="stat"><span className="muted small">ffmpeg</span><strong>{encoder.version ?? 'Found'}</strong></div>
            <div className="stat"><span className="muted small">Library folders allowed</span><strong>{activity.libraryRoots.length ? activity.libraryRoots.join(', ') : 'Anywhere'}</strong></div>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>Now converting</h2>
        {activity.transcoding.length === 0 ? <p className="muted">Nothing is being converted. Files that play directly don't appear here.</p> : (
          <ul className="activity-list">
            {activity.transcoding.map(session => (
              <li key={session.id}>
                <Icon name="activity" size={20} />
                <div className="grow">
                  <strong>{session.title}</strong> <span className="pill">{session.quality}</span> {session.paused && <span className="pill">Paused ahead</span>}
                  <div className="muted small">{session.username} · at {clock(session.position)} · {session.reasons.join(', ')}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

const EVENT_LABELS: Record<string, string> = {
  setup: 'Server set up', login: 'Signed in', login_failed: 'Failed sign-in', login_blocked: 'Sign-in blocked', logout: 'Signed out',
  two_factor_failed: 'Wrong 2FA code', two_factor_enabled: '2FA turned on', two_factor_disabled: '2FA turned off', recovery_code_used: 'Recovery code used',
  password_changed: 'Password changed', password_reset: 'Password reset', user_created: 'User added', user_deleted: 'User deleted',
  user_role_changed: 'Role changed', sessions_revoked: 'Sessions ended', library_added: 'Library added', library_removed: 'Library removed',
};
const WARNING_EVENTS = new Set(['login_failed', 'login_blocked', 'two_factor_failed', 'recovery_code_used', 'two_factor_disabled']);

export function SecurityLog() {
  const [events, setEvents] = useState<SecurityEvent[] | null>(null);
  const [onlyWarnings, setOnlyWarnings] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.events().then(setEvents, caught => setError((caught as Error).message));
  }, []);
  if (error) return <p className="error">{error}</p>;
  if (!events) return <div className="spinner" />;
  const shown = onlyWarnings ? events.filter(event => WARNING_EVENTS.has(event.type)) : events;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Security log</h2>
        <label className="check"><input type="checkbox" checked={onlyWarnings} onChange={event => setOnlyWarnings(event.target.checked)} /> Warnings only</label>
      </div>
      <p className="muted small">Sign-ins, account changes, and library changes from the last 180 days.</p>
      <div className="table-wrap">
        <table className="log">
          <thead><tr><th>When</th><th>Event</th><th>Account</th><th>Address</th><th>Details</th></tr></thead>
          <tbody>
            {shown.map(event => (
              <tr key={event.id} className={WARNING_EVENTS.has(event.type) ? 'warn' : ''}>
                <td>{new Date(event.at).toLocaleString()}</td>
                <td>{EVENT_LABELS[event.type] ?? event.type}</td>
                <td>{event.username ?? '—'}</td>
                <td className="mono small">{event.ip ?? '—'}</td>
                <td className="small">{event.detail ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="muted">Nothing to show.</p>}
      </div>
    </section>
  );
}
