/** Server settings for admins: libraries, users and the security log, as plain tables. */
import { type FormEvent, Fragment, useCallback, useEffect, useState } from 'react';
import { api, type Library, type SecurityEvent, type User, type LibraryKind } from '../../api';
import { LIBRARIES_CHANGED } from '../../components/NavBar';
import { Actions, Row, Section } from '../../components/Sheet';
import { Link } from '../../router';
import { ScanSchedule } from './Server';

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

export const KIND_LABELS: Record<LibraryKind, string> = { movies: 'Movies', shows: 'TV', music: 'Music', audiobooks: 'Audiobooks' };

const FOLDER_NOTES: Record<LibraryKind, string> = {
  movies: 'Path inside the container. One movie per file, ideally Title (Year)/Title (Year).mkv.',
  shows: 'Path inside the container. One folder per show; episodes named like Show - S01E02.mkv.',
  music: 'Path inside the container. Tagged files are read by their tags; otherwise Artist/Album (Year)/01 - Title.flac.',
  audiobooks: 'Path inside the container. One folder per book (Author/Title/…), or one .m4b file per book. Chapters are read from the files.',
};

export function LibrarySettings({ metadataEnabled }: { metadataEnabled: boolean }) {
  const [libraries, setLibraries] = useState<Library[] | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<LibraryKind>('movies');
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
          <p className="notice">Metadata lookups are turned off, so posters come only from <code>poster.jpg</code> files beside your media. Turn a source on in <Link to="/settings/metadata" className="text-link">Metadata</Link>.</p>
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
                    <td>{KIND_LABELS[library.kind]}</td>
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
                            <SkippedFiles files={library.lastResult.skipped} />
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
            <select id="lib-kind" value={kind} onChange={event => setKind(event.target.value as LibraryKind)}>
              <option value="movies">Movies</option>
              <option value="shows">TV shows</option>
              <option value="music">Music</option>
              <option value="audiobooks">Audiobooks</option>
            </select>
          </Row>
          <Row label="Folder" htmlFor="lib-path" note={FOLDER_NOTES[kind]}>
            <input id="lib-path" className="mono" value={path} onChange={event => setPath(event.target.value)} placeholder="/media/movies" required />
            <button type="button" onClick={() => setBrowsing(!browsing)}>Browse…</button>
          </Row>
          {browsing && <FolderPicker start={path} onClose={() => setBrowsing(false)} onPick={folder => { setPath(folder); setBrowsing(false); }} />}
          <Row label=""><button className="primary">Add and scan</button></Row>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </Section>
      <ScanSchedule />
    </>
  );
}

const RATING_LIMITS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];

/** What a member may see: all libraries or some, and an optional highest age rating. */
/** Choices for a daily screen-time allowance, in minutes (0: no limit). */
const DAILY_LIMITS = [0, 30, 60, 90, 120, 180, 240];

type Access = { maxRating: string | null; libraries: number[] | null; kids: boolean; dailyMinutes: number | null; bedtime: string | null };

function AccessEditor({ user, libraries, onSave, onCancel }: { user: User; libraries: Library[]; onSave: (access: Access) => void; onCancel: () => void }) {
  const [maxRating, setMaxRating] = useState(user.maxRating ?? '');
  const [kids, setKids] = useState(!!user.kids);
  const [daily, setDaily] = useState(user.dailyMinutes ?? 0);
  const [bedtimeOn, setBedtimeOn] = useState(!!user.bedtime);
  const [bedFrom, setBedFrom] = useState(user.bedtime?.split('-')[0] ?? '20:30');
  const [bedTo, setBedTo] = useState(user.bedtime?.split('-')[1] ?? '07:00');
  const [all, setAll] = useState(user.libraries === null);
  const [allowed, setAllowed] = useState<number[]>(user.libraries ?? libraries.map(library => library.id));
  return (
    <form className="access-editor" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      onSave({ maxRating: maxRating || null, libraries: all ? null : allowed, kids, dailyMinutes: daily || null, bedtime: bedtimeOn ? `${bedFrom}-${bedTo}` : null });
    }}>
      <Row label="Kids mode" note="A simpler Home with big posters, and no Live TV or settings.">
        <label className="check"><input type="checkbox" checked={kids} onChange={event => setKids(event.target.checked)} /> Kids profile</label>
      </Row>
      <Row label="Daily limit" note="Watching stops once it's used up, and starts again the next day." htmlFor={`daily-${user.id}`}>
        <select id={`daily-${user.id}`} value={daily} onChange={event => setDaily(Number(event.target.value))}>
          {(DAILY_LIMITS.includes(daily) ? DAILY_LIMITS : [...DAILY_LIMITS, daily].sort((a, b) => a - b)).map(minutes => (
            <option key={minutes} value={minutes}>{minutes ? (minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes === 60 ? '' : 's'}`) : 'No limit'}</option>
          ))}
        </select>
      </Row>
      <Row label="Bedtime" note="Nothing plays between these times, in the server's time zone.">
        <span className="status-line">
          <label className="check"><input type="checkbox" checked={bedtimeOn} onChange={event => setBedtimeOn(event.target.checked)} /> From</label>
          <input type="time" value={bedFrom} disabled={!bedtimeOn} onChange={event => setBedFrom(event.target.value)} aria-label="Bedtime starts" required={bedtimeOn} />
          <span>to</span>
          <input type="time" value={bedTo} disabled={!bedtimeOn} onChange={event => setBedTo(event.target.value)} aria-label="Bedtime ends" required={bedtimeOn} />
        </span>
      </Row>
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
  const parts = [
    ...(user.kids ? ['Kids'] : []),
    user.maxRating ? `Up to ${user.maxRating}` : 'Any rating',
    user.libraries ? `${user.libraries.length} of ${libraries.length} libraries` : 'all libraries',
    ...(user.dailyMinutes ? [`${user.dailyMinutes} min a day`] : []),
    ...(user.bedtime ? [`bed ${user.bedtime.replace('-', '–')}`] : []),
  ];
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
        <td className={user.maxRating || user.libraries || user.kids || user.dailyMinutes || user.bedtime ? '' : 'muted'}>{describeAccess(user, libraries)}</td>
        <td>{user.twoFactor ? <span className="status on">On</span> : <span className="status">Off</span>}</td>
        <td className="right">
          {!isMe && (
            <Actions>
              <button className="link-button" onClick={() => act(() => api.updateUser(user.id, { isAdmin: !user.isAdmin }))}>{user.isAdmin ? 'Make member' : 'Make admin'}</button>
              {!user.isAdmin && <button className="link-button" onClick={() => setEditingAccess(!editingAccess)}>Access</button>}
              <Link className="link-button" to={`/settings/history?user=${user.id}`}>History</Link>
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
              onSave={access => act(async () => {
                await api.updateUser(user.id, access);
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

export const EVENT_LABELS: Record<string, string> = {
  setup: 'Server set up', metadata_edited: 'Details edited', login: 'Signed in', login_failed: 'Failed sign-in', login_blocked: 'Sign-in blocked', logout: 'Signed out',
  two_factor_failed: 'Wrong 2FA code', two_factor_enabled: '2FA on', two_factor_disabled: '2FA off', recovery_code_used: 'Recovery code used',
  password_changed: 'Password changed', password_reset: 'Password reset', user_created: 'User added', user_deleted: 'User deleted',
  user_role_changed: 'Role changed', sessions_revoked: 'Sessions ended', library_added: 'Library added', library_removed: 'Library removed',
  user_access_changed: 'Access changed', profile_switched: 'Switched profile', pin_failed: 'Wrong PIN', pin_set: 'PIN set', pin_removed: 'PIN removed',
  settings_changed: 'Settings changed', playback_stopped: 'Playback stopped', playback_messaged: 'Message sent to a viewer',
  backup_downloaded: 'Backup downloaded', backup_restore_staged: 'Backup uploaded to restore', server_restarted: 'Server restarted',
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
                <td className="nowrap">{EVENT_LABELS[event.type] ?? event.type}</td>
                <td>{event.username ?? '—'}</td>
                <td className="mono nowrap">{event.ip ?? '—'}</td>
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

/**
 * The files a scan skipped, a line per show or folder with how many and why,
 * opened to list the files themselves.
 */
function SkippedFiles({ files }: { files: string[] }) {
  const groups = new Map<string, { reasons: Map<string, number>; files: string[] }>();
  for (const line of files) {
    const reason = /\(([^()]*)\)$/.exec(line)?.[1] ?? '';
    const file = reason ? line.slice(0, -reason.length - 3) : line;
    const folder = file.includes('/') ? file.split('/')[0]! : 'Library folder';
    const group = groups.get(folder) ?? { reasons: new Map<string, number>(), files: [] };
    groups.set(folder, group);
    group.reasons.set(reason, (group.reasons.get(reason) ?? 0) + 1);
    group.files.push(file.slice(folder.length + 1) || file);
  }
  return (
    <ul className="skipped-groups small">
      {[...groups].sort((a, b) => b[1].files.length - a[1].files.length).map(([folder, group]) => (
        <li key={folder}>
          <details>
            <summary>
              <strong>{folder}</strong> <span className="muted">{group.files.length} file{group.files.length === 1 ? '' : 's'}: {[...group.reasons.keys()].filter(Boolean).join('; ') || 'skipped'}</span>
            </summary>
            <ul className="mono">{group.files.slice(0, 200).map(file => <li key={file}>{file}</li>)}</ul>
            {group.files.length > 200 && <p className="muted">and {group.files.length - 200} more</p>}
          </details>
        </li>
      ))}
    </ul>
  );
}
