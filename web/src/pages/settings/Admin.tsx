/** Server settings for admins: libraries, users, live activity, and the security log, as plain tables. */
import { type FormEvent, Fragment, useCallback, useEffect, useState } from 'react';
import { type Activity, api, clock, type Library, type OpenSubtitlesStatus, type SecurityEvent, type User } from '../../api';
import { LIBRARIES_CHANGED } from '../../components/NavBar';
import { Actions, Row, Section } from '../../components/Sheet';

const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Browses the server's folders (inside the allowed library roots) to pick a library location. */
function FolderPicker({ start, onPick, onClose }: { start: string; onPick: (folder: string) => void; onClose: () => void }) {
  const [listing, setListing] = useState<Awaited<ReturnType<typeof api.folders>> | null>(null);
  const [error, setError] = useState('');
  const open = useCallback((folder: string | null) => {
    setError('');
    api.folders(folder).then(setListing, caught => {
      setError((caught as Error).message);
      if (folder) void api.folders(null).then(setListing, () => {});
    });
  }, []);
  useEffect(() => open(start || null), [open, start]);
  return (
    <div className="folder-picker">
      <div className="folder-path">
        <span className="mono">{listing?.path ?? 'Choose a starting folder'}</span>
        <span className="text-actions">
          {listing?.path && <button type="button" className="link-button" onClick={() => onPick(listing.path!)}>Use this folder</button>}
          <button type="button" className="link-button" onClick={onClose}>Close</button>
        </span>
      </div>
      {error && <p className="error small">{error}</p>}
      <ul className="folder-list">
        {listing?.path && <li><button type="button" onClick={() => open(listing.parent)}>{listing.parent ? '..' : '← Starting folders'}</button></li>}
        {listing?.folders.map(folder => <li key={folder.path}><button type="button" onClick={() => open(folder.path)}>{folder.name}</button></li>)}
        {listing && listing.folders.length === 0 && <li className="muted small">No folders here.</li>}
        {listing?.truncated && <li className="muted small">Only the first 1,000 folders are shown.</li>}
      </ul>
    </div>
  );
}

export function LibrarySettings({ metadataEnabled }: { metadataEnabled: boolean }) {
  const [libraries, setLibraries] = useState<Library[] | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'movies' | 'shows'>('movies');
  const [path, setPath] = useState('');
  const [browsing, setBrowsing] = useState(false);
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
    <>
      <Section title="Libraries">
        {!metadataEnabled && (
          <p className="notice">Metadata lookups are turned off (<code>METADATA_SOURCES=none</code>). Posters come only from <code>poster.jpg</code> files beside your media.</p>
        )}
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Name</th><th>Type</th><th>Folder</th><th className="num">Titles</th><th>Last scan</th><th /></tr></thead>
            <tbody>
              {libraries?.length === 0 && <tr><td colSpan={6} className="muted">No libraries yet.</td></tr>}
              {libraries?.map(library => (
                <Fragment key={library.id}>
                  <tr>
                    <td><strong>{library.name}</strong></td>
                    <td>{library.kind === 'movies' ? 'Movies' : 'TV'}</td>
                    <td className="mono">{library.path}</td>
                    <td className="num">{library.itemCount}</td>
                    <td>{library.scanning ? <span className="status on">Scanning</span> : library.last_scan_at ? when(library.last_scan_at) : '—'}</td>
                    <td className="right">
                      <Actions>
                        <button className="link-button" disabled={library.scanning} onClick={() => act(() => api.scanLibrary(library.id))}>Scan</button>
                        <button className="link-button" disabled={library.scanning} onClick={() => act(() => api.refreshMetadata(library.id))}>Refresh artwork</button>
                        <button className="link-button danger" onClick={() => confirm(`Remove ${library.name}? Files stay on disk; Kino forgets them and their watch history.`) && act(() => api.removeLibrary(library.id), true)}>Remove</button>
                      </Actions>
                    </td>
                  </tr>
                  {(library.lastResult?.error || !!library.lastResult?.skipped.length) && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        {library.lastResult?.error && <span className="error">{library.lastResult.error}</span>}
                        {!!library.lastResult?.skipped.length && (
                          <details>
                            <summary>{library.lastResult.skipped.length} file(s) skipped in the last scan</summary>
                            <ul className="mono small">{library.lastResult.skipped.slice(0, 50).map(skipped => <li key={skipped}>{skipped}</li>)}</ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Add library">
        <form onSubmit={add}>
          <Row label="Name" htmlFor="lib-name"><input id="lib-name" value={name} onChange={event => setName(event.target.value)} placeholder="Movies" required maxLength={64} /></Row>
          <Row label="Type" htmlFor="lib-kind">
            <select id="lib-kind" value={kind} onChange={event => setKind(event.target.value as 'movies' | 'shows')}>
              <option value="movies">Movies</option>
              <option value="shows">TV shows</option>
            </select>
          </Row>
          <Row label="Folder" htmlFor="lib-path" note={kind === 'movies' ? 'Path inside the container. One movie per file, ideally Title (Year)/Title (Year).mkv.' : 'Path inside the container. One folder per show; episodes named like Show - S01E02.mkv.'}>
            <input id="lib-path" className="mono" value={path} onChange={event => setPath(event.target.value)} placeholder="/media/movies" required />
            <button type="button" onClick={() => setBrowsing(!browsing)}>Browse…</button>
          </Row>
          {browsing && <FolderPicker start={path} onClose={() => setBrowsing(false)} onPick={folder => { setPath(folder); setBrowsing(false); }} />}
          <Row label=""><button className="primary">Add and scan</button></Row>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </Section>
      <OpenSubtitlesSettings />
    </>
  );
}

/** The admin's OpenSubtitles account, which lifts the daily download limit for subtitles found from the player. */
function OpenSubtitlesSettings() {
  const [status, setStatus] = useState<OpenSubtitlesStatus | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.openSubtitles().then(setStatus, () => {});
  }, []);
  if (!status) return null;

  const save = (account: { username: string; password: string } | null) => {
    setBusy(true);
    setError('');
    api.setOpenSubtitlesAccount(account).then(
      next => {
        setStatus(next);
        setPassword('');
      },
      caught => setError((caught as Error).message),
    ).finally(() => setBusy(false));
  };

  return (
    <Section title="Subtitles online">
      {!status.available ? (
        <p className="muted">Searching OpenSubtitles needs an API key: set <code>OPENSUBTITLES_API_KEY</code>. See the README.</p>
      ) : status.username ? (
        <>
          <p>Signed in to OpenSubtitles as <strong>{status.username}</strong>.{status.refused && <span className="error"> OpenSubtitles refused this account; sign in again.</span>}</p>
          <button className="link-button danger" disabled={busy} onClick={() => save(null)}>Sign out</button>
        </>
      ) : (
        <form onSubmit={(event: FormEvent) => { event.preventDefault(); save({ username, password }); }}>
          <p className="muted">Admins can search OpenSubtitles from the player's subtitle menu. Without an account that allows 5 downloads a day; with a free OpenSubtitles account, 20.</p>
          <Row label="Username" htmlFor="os-user"><input id="os-user" value={username} onChange={event => setUsername(event.target.value)} autoComplete="off" required /></Row>
          <Row label="Password" htmlFor="os-pass"><input id="os-pass" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="off" required /></Row>
          <Row label=""><button className="primary" disabled={busy}>Sign in</button></Row>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </Section>
  );
}

const RATING_LIMITS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];

/** What a member may see: all libraries or some, and an optional highest age rating. */
function AccessEditor({ user, libraries, onSave, onCancel }: { user: User; libraries: Library[]; onSave: (maxRating: string | null, allowed: number[] | null) => void; onCancel: () => void }) {
  const [maxRating, setMaxRating] = useState(user.maxRating ?? '');
  const [all, setAll] = useState(user.libraries === null);
  const [allowed, setAllowed] = useState<number[]>(user.libraries ?? libraries.map(library => library.id));
  return (
    <form className="access-editor" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      onSave(maxRating || null, all ? null : allowed);
    }}>
      <Row label="Highest rating" note={maxRating ? 'Unrated titles are hidden too.' : 'TV ratings follow the matching film rating.'} htmlFor={`rating-${user.id}`}>
        <select id={`rating-${user.id}`} value={maxRating} onChange={event => setMaxRating(event.target.value)}>
          <option value="">No limit</option>
          {RATING_LIMITS.map(rating => <option key={rating} value={rating}>{rating} and below</option>)}
        </select>
      </Row>
      <Row label="Libraries">
        <div className="stack tight">
          <label className="check"><input type="checkbox" checked={all} onChange={event => setAll(event.target.checked)} /> All, including ones added later</label>
          {!all && libraries.map(library => (
            <label key={library.id} className="check">
              <input type="checkbox" checked={allowed.includes(library.id)}
                onChange={event => setAllowed(event.target.checked ? [...allowed, library.id] : allowed.filter(id => id !== library.id))} />
              {library.name}
            </label>
          ))}
        </div>
      </Row>
      <Row label=""><span className="status-line"><button className="primary">Save access</button><button type="button" className="link-button" onClick={onCancel}>Cancel</button></span></Row>
    </form>
  );
}

function describeAccess(user: User, libraries: Library[]): string {
  if (user.isAdmin) return 'Everything';
  const parts = [user.maxRating ? `Up to ${user.maxRating}` : 'Any rating', user.libraries ? `${user.libraries.length} of ${libraries.length} libraries` : 'all libraries'];
  return parts.join(', ');
}

function UserRow({ user, me, libraries, onChanged, onError }: { user: User; me: User; libraries: Library[]; onChanged: () => void; onError: (message: string) => void }) {
  const [resetting, setResetting] = useState(false);
  const [editingAccess, setEditingAccess] = useState(false);
  const [password, setPassword] = useState('');
  const act = (action: () => Promise<unknown>) => void action().then(onChanged, caught => onError((caught as Error).message));
  const isMe = user.id === me.id;
  return (
    <>
      <tr>
        <td><strong>{user.username}</strong>{isMe && <span className="muted"> (you)</span>}</td>
        <td>{user.isAdmin ? 'Admin' : 'Member'}</td>
        <td className={user.maxRating || user.libraries ? '' : 'muted'}>{describeAccess(user, libraries)}</td>
        <td>{user.twoFactor ? <span className="status on">On</span> : <span className="status">Off</span>}</td>
        <td className="right">
          {!isMe && (
            <Actions>
              <button className="link-button" onClick={() => act(() => api.updateUser(user.id, { isAdmin: !user.isAdmin }))}>{user.isAdmin ? 'Make member' : 'Make admin'}</button>
              {!user.isAdmin && <button className="link-button" onClick={() => setEditingAccess(!editingAccess)}>Access</button>}
              <button className="link-button" onClick={() => setResetting(!resetting)}>Password</button>
              {user.twoFactor && <button className="link-button" onClick={() => confirm(`Turn off two-step verification for ${user.username}? Only if they lost their phone and recovery codes.`) && act(() => api.updateUser(user.id, { resetTwoFactor: true }))}>Reset 2FA</button>}
              <button className="link-button" onClick={() => act(() => api.signOutUser(user.id))}>Sign out</button>
              <button className="link-button danger" onClick={() => confirm(`Delete ${user.username} and their watch history?`) && act(() => api.removeUser(user.id))}>Delete</button>
            </Actions>
          )}
        </td>
      </tr>
      {editingAccess && (
        <tr className="detail-row">
          <td colSpan={5}>
            <AccessEditor user={user} libraries={libraries} onCancel={() => setEditingAccess(false)}
              onSave={(maxRating, allowed) => act(async () => {
                await api.updateUser(user.id, { maxRating, libraries: allowed });
                setEditingAccess(false);
              })} />
          </td>
        </tr>
      )}
      {resetting && (
        <tr className="detail-row">
          <td colSpan={5}>
            <form className="inline" onSubmit={(event: FormEvent) => {
              event.preventDefault();
              act(async () => {
                await api.updateUser(user.id, { password });
                setPassword('');
                setResetting(false);
              });
            }}>
              <label htmlFor={`reset-${user.id}`}>New password for {user.username}</label>
              <input id={`reset-${user.id}`} type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={10} required autoComplete="new-password" />
              <button className="primary">Set</button>
              <button type="button" className="link-button" onClick={() => setResetting(false)}>Cancel</button>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

export function UserSettings({ me }: { me: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api.users().then(setUsers, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
    api.libraries().then(setLibraries, () => {});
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
    <>
      <Section title="Users">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Name</th><th>Role</th><th>Can see</th><th>Two-step</th><th /></tr></thead>
            <tbody>{users.map(user => <UserRow key={user.id} user={user} me={me} libraries={libraries} onChanged={() => void load()} onError={setError} />)}</tbody>
          </table>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </Section>
      <Section title="Add user">
        <form onSubmit={add}>
          <Row label="Username" htmlFor="new-user"><input id="new-user" value={username} onChange={event => setUsername(event.target.value)} required maxLength={32} autoComplete="off" /></Row>
          <Row label="Password" note="10 characters or more." htmlFor="new-password"><input id="new-password" type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={10} autoComplete="new-password" /></Row>
          <Row label="Admin" note="Can manage libraries and users.">
            <input type="checkbox" role="switch" className="switch" checked={isAdmin} onChange={event => setIsAdmin(event.target.checked)} aria-label="Admin" />
          </Row>
          <Row label=""><button className="primary">Add user</button></Row>
        </form>
      </Section>
    </>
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
      <Section title="Video conversion">
        {encoder && !encoder.ffmpeg ? (
          <p className="notice">ffmpeg wasn't found, so files a browser can't play directly won't play. The Docker image includes it; outside Docker, install ffmpeg or set <code>FFMPEG_PATH</code>.</p>
        ) : (
          <>
            <Row label="Encoder"><span className="mono">{encoder ? encoder.encoder ?? 'none' : 'checking…'}</span></Row>
            <Row label="Hardware"><span>{encoder ? (encoder.hardware ? 'GPU' : 'CPU only') : '—'}</span></Row>
            <Row label="HDR tone mapping" note="Converted HDR video is mapped to SDR so it doesn't look washed out.">
              <span className="mono">{encoder ? encoder.toneMapping ?? 'unavailable' : '—'}</span>
            </Row>
            <Row label="ffmpeg"><span className="mono">{encoder?.version ?? '—'}</span></Row>
            <Row label="Metadata sources" note="Tried in this order. TMDB joins when TMDB_API_KEY is set.">
              <span>{activity.metadataSources?.length ? activity.metadataSources.map(source => `${source.label} (${source.kinds.map(kind => (kind === 'movie' ? 'movies' : 'TV')).join(', ')})`).join(' → ') : 'none'}</span>
            </Row>
            <Row label="Library folders" note="Set by LIBRARY_ROOTS."><span className="mono">{activity.libraryRoots.length ? activity.libraryRoots.join(', ') : 'anywhere'}</span></Row>
          </>
        )}
      </Section>
      <Section title="Converting now">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Title</th><th>User</th><th>Quality</th><th className="num">Position</th><th>Why</th></tr></thead>
            <tbody>
              {activity.transcoding.length === 0 && <tr><td colSpan={5} className="muted">Nothing. Files that play directly don't appear here.</td></tr>}
              {activity.transcoding.map(session => (
                <tr key={session.id}>
                  <td><strong>{session.title}</strong>{session.paused && <span className="pill">Ahead</span>}</td>
                  <td>{session.username}</td>
                  <td className="mono">{session.quality}</td>
                  <td className="num mono">{clock(session.position)}</td>
                  <td className="muted">{session.reasons.join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

export const EVENT_LABELS: Record<string, string> = {
  setup: 'Server set up', login: 'Signed in', login_failed: 'Failed sign-in', login_blocked: 'Sign-in blocked', logout: 'Signed out',
  two_factor_failed: 'Wrong 2FA code', two_factor_enabled: '2FA on', two_factor_disabled: '2FA off', recovery_code_used: 'Recovery code used',
  password_changed: 'Password changed', password_reset: 'Password reset', user_created: 'User added', user_deleted: 'User deleted',
  user_role_changed: 'Role changed', sessions_revoked: 'Sessions ended', library_added: 'Library added', library_removed: 'Library removed',
  user_access_changed: 'Access changed', profile_switched: 'Switched profile', pin_failed: 'Wrong PIN', pin_set: 'PIN set', pin_removed: 'PIN removed',
};
const WARNING_EVENTS = new Set(['login_failed', 'login_blocked', 'two_factor_failed', 'recovery_code_used', 'two_factor_disabled', 'pin_failed']);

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
    <Section title="Security log" aside={<label className="check"><input type="checkbox" checked={onlyWarnings} onChange={event => setOnlyWarnings(event.target.checked)} /> Warnings only</label>}>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>When</th><th>Event</th><th>Account</th><th>Address</th><th>Details</th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={5} className="muted">Nothing to show.</td></tr>}
            {shown.map(event => (
              <tr key={event.id} className={WARNING_EVENTS.has(event.type) ? 'warn' : ''}>
                <td className="mono nowrap">{when(event.at)}</td>
                <td>{EVENT_LABELS[event.type] ?? event.type}</td>
                <td>{event.username ?? '—'}</td>
                <td className="mono">{event.ip ?? '—'}</td>
                <td className="muted">{event.detail ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">Kept for 180 days.</p>
    </Section>
  );
}
