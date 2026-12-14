/**
 * Server settings an admin changes here rather than in the container:
 * - Metadata: the TMDB key, which sources are used and in what order,
 *   artwork from video, and OpenSubtitles (key and account).
 * - Conversion: the encoder, how many conversions may run, the background
 *   jobs (seek thumbnails, intro detection), and what's converting now.
 * - The library scan schedule, shown on the Libraries tab.
 *
 * A setting fixed by an environment variable is shown but can't be changed.
 * Keys are checked with their service before they're saved, and the server
 * never sends one back, only how it ends.
 */
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { type Activity, api, clock, type MetadataSourceName, type OpenSubtitlesStatus, type SecretValue, type ServerSettingsView, type SettingsPatch, type SettingView } from '../../api';
import { Icon } from '../../components/Icon';
import { Actions, Row, Section, Switch } from '../../components/Sheet';

/** Loads the server settings and saves changes, keeping the latest view. */
function useServerSettings() {
  const [view, setView] = useState<ServerSettingsView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api.serverSettings().then(setView, caught => setError((caught as Error).message));
  }, []);
  const save = useCallback(async (patch: SettingsPatch): Promise<string | null> => {
    try {
      setView(await api.saveServerSettings(patch));
      return null;
    } catch (caught) {
      return (caught as Error).message;
    }
  }, []);
  return { view, setView, error, save };
}

function Locked({ setting }: { setting: SettingView<unknown> }) {
  return setting.locked ? <span className="locked-note"><Icon name="lock" size={13} /> Set by <code>{setting.env}</code> in the container</span> : null;
}

/** Saves one setting as soon as it changes, showing a failure next to it. */
function useInstantSave(save: (patch: SettingsPatch) => Promise<string | null>) {
  const [error, setError] = useState('');
  const apply = (patch: SettingsPatch) => {
    setError('');
    void save(patch).then(message => message && setError(message));
  };
  return { error, apply };
}

/**
 * An API key: whether one is set (and how it ends), a field to enter a new
 * one, a button to check it with the service without saving, and remove.
 */
function KeyField({ name, service, setting, save }: { name: 'tmdbKey' | 'openSubtitlesKey'; service: string; setting: SettingView<SecretValue>; save: (patch: SettingsPatch) => Promise<string | null> }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { set, last4 } = setting.value;

  const run = async (work: () => Promise<string | null>, success: string) => {
    setBusy(true);
    setResult(null);
    const message = await work();
    setBusy(false);
    setResult(message ? { ok: false, message } : { ok: true, message: success });
    return !message;
  };
  const check = () => run(() => api.checkKey(name, key.trim() || undefined).then(() => null, caught => (caught as Error).message), `${service} accepted this key.`);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => save({ [name]: key.trim() }), `Saved. ${service} accepted the key and Kino is using it now.`)) {
      setKey('');
      setEditing(false);
    }
  };

  const status = set ? (
    <span className="key-status"><span className="pill good">Key set</span>{last4 && <span className="muted mono">ends in {last4}</span>}</span>
  ) : (
    <span className="pill">Not set</span>
  );

  return (
    <div className="key-field">
      {setting.locked || (set && !editing) ? (
        <div className="key-row">
          {status}
          <Locked setting={setting} />
          <Actions>
            <button type="button" className="link-button" disabled={busy || !set} onClick={() => void check()}>{busy ? 'Checking…' : 'Test'}</button>
            {!setting.locked && <button type="button" className="link-button" onClick={() => { setEditing(true); setResult(null); }}>Replace</button>}
            {!setting.locked && (
              <button type="button" className="link-button danger" disabled={busy} onClick={() => confirm(`Remove the ${service} key?`) && void run(() => save({ [name]: null }), 'Removed.')}>Remove</button>
            )}
          </Actions>
        </div>
      ) : (
        <form className="key-row" onSubmit={submit}>
          <input
            type="password"
            className="mono"
            value={key}
            onChange={event => setKey(event.target.value)}
            placeholder={`Paste your ${service} API key`}
            autoComplete="off"
            spellCheck={false}
            aria-label={`${service} API key`}
            required
          />
          <button type="button" disabled={busy || !key.trim()} onClick={() => void check()}>Test</button>
          <button className="primary" disabled={busy || !key.trim()}>{busy ? 'Checking…' : 'Save'}</button>
          {set && <button type="button" className="link-button" onClick={() => { setEditing(false); setKey(''); setResult(null); }}>Cancel</button>}
        </form>
      )}
      {result && (
        <p className={result.ok ? 'key-result ok' : 'key-result error'} role={result.ok ? 'status' : 'alert'}>
          <Icon name={result.ok ? 'check' : 'alert'} size={14} /> {result.message}
        </p>
      )}
    </div>
  );
}

const SOURCE_INFO: Record<MetadataSourceName, { label: string; note: string }> = {
  tmdb: { label: 'TMDB', note: 'Movies and TV. The best artwork and ratings, and the trending rows in libraries. Needs a key.' },
  tvmaze: { label: 'TVmaze', note: 'TV shows and episodes. No key needed.' },
  wikidata: { label: 'Wikidata + Wikipedia', note: 'Movies and TV. No key needed.' },
};

/** Which sources are used, and in what order: the first that finds a title wins. */
function SourceOrder({ setting, hasTmdbKey, save }: { setting: SettingView<MetadataSourceName[]>; hasTmdbKey: boolean; save: (patch: SettingsPatch) => Promise<string | null> }) {
  const all = Object.keys(SOURCE_INFO) as MetadataSourceName[];
  const initial = [...setting.value, ...all.filter(source => !setting.value.includes(source))];
  const [order, setOrder] = useState(initial);
  const [on, setOn] = useState(new Set(setting.value));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const chosen = order.filter(source => on.has(source));
  const changed = chosen.join() !== setting.value.join();

  const move = (index: number, by: number) => {
    const next = [...order];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    setOrder(next);
  };
  const apply = async () => {
    const error = await save({ metadataSources: chosen });
    setMessage(error ? { ok: false, text: error } : { ok: true, text: 'Saved. New lookups use this order.' });
  };

  return (
    <>
      <ol className="source-order">
        {order.map((source, index) => (
          <li key={source} className={on.has(source) ? '' : 'off'}>
            <Switch
              checked={on.has(source)}
              disabled={setting.locked}
              label={`Use ${SOURCE_INFO[source].label}`}
              onChange={value => {
                const next = new Set(on);
                if (value) next.add(source);
                else next.delete(source);
                setOn(next);
              }}
            />
            <span className="source-name">
              <strong>{SOURCE_INFO[source].label}</strong>
              <span className="muted small">{SOURCE_INFO[source].note}{source === 'tmdb' && on.has('tmdb') && !hasTmdbKey ? ' Skipped until a key is added.' : ''}</span>
            </span>
            {!setting.locked && (
              <span className="source-move">
                <button type="button" className="icon-button" disabled={index === 0} aria-label={`Move ${SOURCE_INFO[source].label} up`} onClick={() => move(index, -1)}><Icon name="chevron-up" size={16} /></button>
                <button type="button" className="icon-button" disabled={index === order.length - 1} aria-label={`Move ${SOURCE_INFO[source].label} down`} onClick={() => move(index, 1)}><Icon name="chevron-down" size={16} /></button>
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="key-row">
        <Locked setting={setting} />
        {!setting.locked && <button className="primary" disabled={!changed} onClick={() => void apply()}>Save order</button>}
        {!chosen.length && <span className="muted small">With no sources, posters come only from files beside your media.</span>}
      </div>
      {message && <p className={message.ok ? 'key-result ok' : 'key-result error'}>{message.text}</p>}
    </>
  );
}

/** The admin's OpenSubtitles account, which raises the daily download limit. */
function OpenSubtitlesAccount({ status, onChanged }: { status: OpenSubtitlesStatus; onChanged: (status: OpenSubtitlesStatus) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = (account: { username: string; password: string } | null) => {
    setBusy(true);
    setError('');
    api.setOpenSubtitlesAccount(account).then(
      next => {
        onChanged(next);
        setPassword('');
      },
      caught => setError((caught as Error).message),
    ).finally(() => setBusy(false));
  };
  return (
    <Row label="Account" note="Optional. Without one, OpenSubtitles allows 5 downloads a day; with a free account, 20.">
      {status.username ? (
        <span className="key-row">
          <span>Signed in as <strong>{status.username}</strong></span>
          {status.refused && <span className="error small">OpenSubtitles refused this account. Sign in again.</span>}
          <button className="link-button danger" disabled={busy} onClick={() => save(null)}>Sign out</button>
        </span>
      ) : (
        <form className="key-row" onSubmit={(event: FormEvent) => { event.preventDefault(); save({ username, password }); }}>
          <input value={username} onChange={event => setUsername(event.target.value)} placeholder="Username" autoComplete="off" aria-label="OpenSubtitles username" required />
          <input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder="Password" autoComplete="off" aria-label="OpenSubtitles password" required />
          <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
    </Row>
  );
}


const TONE_MAPPERS: Record<string, string> = { tonemapx: 'CPU (tonemapx)', zscale: 'CPU (zscale)', cuda: 'GPU (CUDA)', opencl: 'GPU (OpenCL)', vaapi: 'GPU (VA-API)', qsv: 'GPU (Quick Sync)' };
export function MetadataSettings() {
  const { view, setView, error, save } = useServerSettings();
  const instant = useInstantSave(save);
  const [refreshing, setRefreshing] = useState('');
  if (error) return <p className="error">{error}</p>;
  if (!view) return <div className="spinner" />;
  const { settings } = view;

  const refreshAll = async () => {
    setRefreshing('Starting…');
    try {
      const libraries = await api.libraries();
      for (const library of libraries) await api.refreshMetadata(library.id);
      setRefreshing(`Looking up ${libraries.length === 1 ? 'your library' : `all ${libraries.length} libraries`} again. Follow along on the Dashboard.`);
    } catch (caught) {
      setRefreshing((caught as Error).message);
    }
  };

  return (
    <>
      <Section title="TMDB">
        <p className="sheet-intro">
          With a free TMDB key, Kino gets better artwork, ratings and cast, and libraries get <strong>Trending</strong>, <strong>Popular</strong> and <strong>Must watch</strong> rows.
          Get one at <a className="text-link" href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer noopener">themoviedb.org → Settings → API</a>. Either the API key or the read access token works.
        </p>
        <Row label="API key"><KeyField name="tmdbKey" service="TMDB" setting={settings.tmdbKey} save={save} /></Row>
        <Row label="Look up again" note="Titles already looked up keep what they have. Look them up again to use a new key or source order.">
          <span className="key-row">
            <button onClick={() => void refreshAll()}>Refresh all libraries</button>
            {refreshing && <span className="muted small">{refreshing}</span>}
          </span>
        </Row>
      </Section>
      <Section title="Sources">
        <p className="sheet-intro">Kino asks these in order and keeps the first match. Fix match on a title can still pick from any of them.</p>
        <SourceOrder key={settings.metadataSources.value.join()} setting={settings.metadataSources} hasTmdbKey={settings.tmdbKey.value.set} save={save} />
      </Section>
      <Section title="Artwork">
        <Row label="Artwork from the video" note="When no source has a backdrop or episode image, take one from the video itself.">
          <Switch checked={settings.videoArtwork.value} disabled={settings.videoArtwork.locked} label="Artwork from the video" onChange={value => instant.apply({ videoArtwork: value })} />
          <Locked setting={settings.videoArtwork} />
        </Row>
        {instant.error && <p className="error" role="alert">{instant.error}</p>}
      </Section>
      <Section title="Subtitles online">
        <p className="sheet-intro">
          With an OpenSubtitles key, admins can find and download subtitles from the player's subtitle menu.
          Get one at <a className="text-link" href="https://www.opensubtitles.com/en/consumers" target="_blank" rel="noreferrer noopener">opensubtitles.com → API consumers</a>.
        </p>
        <Row label="API key"><KeyField name="openSubtitlesKey" service="OpenSubtitles" setting={settings.openSubtitlesKey} save={save} /></Row>
        {view.openSubtitles.available && <OpenSubtitlesAccount status={view.openSubtitles} onChanged={status => setView({ ...view, openSubtitles: status })} />}
      </Section>
    </>
  );
}

const SCAN_CHOICES = [0, 15, 30, 60, 180, 360, 720, 1440];
const scanLabel = (minutes: number) => (minutes === 0 ? 'Only when I press Scan' : minutes < 60 ? `Every ${minutes} minutes` : minutes === 60 ? 'Every hour' : minutes === 1440 ? 'Once a day' : `Every ${minutes / 60} hours`);

/** How often libraries are scanned for new files; shown on the Libraries tab. */
export function ScanSchedule() {
  const { view, save } = useServerSettings();
  const instant = useInstantSave(save);
  if (!view) return null;
  const setting = view.settings.scanIntervalMinutes;
  const choices = SCAN_CHOICES.includes(setting.value) ? SCAN_CHOICES : [...SCAN_CHOICES, setting.value].sort((a, b) => a - b);
  return (
    <Section title="Scanning">
      <Row label="Scan for new files" htmlFor="scan-interval" note="Libraries are also scanned when Kino starts.">
        <select id="scan-interval" value={setting.value} disabled={setting.locked} onChange={event => instant.apply({ scanIntervalMinutes: Number(event.target.value) })}>
          {choices.map(minutes => <option key={minutes} value={minutes}>{scanLabel(minutes)}</option>)}
        </select>
        <Locked setting={setting} />
      </Row>
      {instant.error && <p className="error" role="alert">{instant.error}</p>}
    </Section>
  );
}

/** Video conversion: the encoder, the limit, background jobs, and what's converting now. */
export function ConversionSettings() {
  const { view, error: settingsError, save } = useServerSettings();
  const instant = useInstantSave(save);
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
  if (error || settingsError) return <p className="error">{error || settingsError}</p>;
  if (!activity || !view) return <div className="spinner" />;
  const { encoder } = activity;
  const { settings } = view;

  return (
    <>
      <Section title="Video conversion">
        <p className="sheet-intro">Files a browser can't play directly are converted while they're watched. Everything else plays as it is.</p>
        {encoder && !encoder.ffmpeg ? (
          <p className="notice">ffmpeg wasn't found, so files a browser can't play directly won't play. The Docker image includes it; outside Docker, install ffmpeg or set <code>FFMPEG_PATH</code>.</p>
        ) : (
          <>
            <Row label="Encoder"><span className="mono">{encoder ? encoder.encoder ?? 'none' : 'checking…'}</span>{encoder && <span className={encoder.hardware ? 'pill good' : 'pill'}>{encoder.hardware ? 'GPU' : 'CPU'}</span>}</Row>
            {encoder?.gpuNote && <p className="notice">{encoder.gpuNote}</p>}
            <Row label="HDR tone mapping" note="Converted HDR video is mapped to SDR so it doesn't look washed out."><span className="mono">{encoder ? (encoder.toneMapping ? TONE_MAPPERS[encoder.toneMapping] ?? encoder.toneMapping : 'unavailable') : '—'}</span></Row>
            <Row label="ffmpeg"><span className="mono">{encoder?.version ?? '—'}</span></Row>
          </>
        )}
        <Row label="Conversions at once" htmlFor="max-transcodes" note="More than this and new viewers are asked to wait. 0 turns conversion off.">
          <select id="max-transcodes" value={settings.maxTranscodes.value} disabled={settings.maxTranscodes.locked} onChange={event => instant.apply({ maxTranscodes: Number(event.target.value) })}>
            {[0, 1, 2, 3, 4, 6, 8, 12, 16].concat([0, 1, 2, 3, 4, 6, 8, 12, 16].includes(settings.maxTranscodes.value) ? [] : [settings.maxTranscodes.value]).sort((a, b) => a - b).map(count => (
              <option key={count} value={count}>{count === 0 ? 'Off' : count}</option>
            ))}
          </select>
          <Locked setting={settings.maxTranscodes} />
        </Row>
      </Section>
      <Section title="Background jobs">
        <Row label="Seek-bar thumbnails" note="Made the first time a title is played, so scrubbing shows where you'll land.">
          <Switch checked={settings.trickplay.value} disabled={settings.trickplay.locked} label="Seek-bar thumbnails" onChange={value => instant.apply({ trickplay: value })} />
          <Locked setting={settings.trickplay} />
        </Row>
        <Row label="Find intros and credits" note="After a TV library is scanned, listens to each season to find the intro and credits for Skip intro.">
          <Switch checked={settings.detectIntros.value} disabled={settings.detectIntros.locked} label="Find intros and credits" onChange={value => instant.apply({ detectIntros: value })} />
          <Locked setting={settings.detectIntros} />
        </Row>
        {instant.error && <p className="error" role="alert">{instant.error}</p>}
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
