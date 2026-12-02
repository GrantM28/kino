/**
 * Your account's security: password, two-factor sign-in (with a QR code for
 * authenticator apps and one-time recovery codes), and the devices that are
 * signed in.
 */
import qrcode from 'qrcode-generator';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { api, type SessionInfo, type User } from '../../api';
import { Icon } from '../../components/Icon';

/** Renders the otpauth link as an SVG QR code, built locally so the secret never leaves the page. */
function QrCode({ text }: { text: string }) {
  const svg = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    let path = '';
    for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (code.isDark(row, col)) path += `M${col + 4},${row + 4}h1v1h-1z`;
    return { size: count + 8, path };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${svg.size} ${svg.size}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={svg.path} fill="#000" />
    </svg>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Kino recovery codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'kino-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="callout">
      <strong>Save your recovery codes</strong>
      <p className="small">If you lose your phone, each of these signs you in once. They won't be shown again.</p>
      <ol className="recovery-codes">{codes.map(code => <li key={code} className="mono">{code}</li>)}</ol>
      <div className="actions">
        <button onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
        <button onClick={download}>Download</button>
        <button className="primary" onClick={onDone}>I've saved them</button>
      </div>
    </div>
  );
}

function TwoFactor({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  const [stage, setStage] = useState<'idle' | 'password' | 'scan' | 'codes' | 'disable' | 'regenerate'>('idle');
  const [password, setPassword] = useState('');
  const [enrollment, setEnrollment] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setStage('idle');
    setPassword('');
    setCode('');
    setEnrollment(null);
    setError('');
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <h2><Icon name="shield" size={20} /> Two-step verification</h2>
        <span className={user.twoFactor ? 'pill good' : 'pill'}>{user.twoFactor ? 'On' : 'Off'}</span>
      </div>
      <p className="muted small">After your password, Kino asks for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden, and others). A stolen password alone won't get in.</p>

      {stage === 'idle' && (
        <div className="actions">
          {user.twoFactor ? (
            <>
              <button onClick={() => setStage('regenerate')}>New recovery codes</button>
              <button className="danger" onClick={() => setStage('disable')}>Turn off</button>
            </>
          ) : (
            <button className="primary" onClick={() => setStage('password')}>Turn on</button>
          )}
        </div>
      )}

      {(stage === 'password' || stage === 'disable' || stage === 'regenerate') && (
        <form className="stack" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(async () => {
            if (stage === 'password') {
              setEnrollment(await api.startTwoFactor(password));
              setStage('scan');
            } else if (stage === 'disable') {
              await api.disableTwoFactor(password);
              onUserChanged({ ...user, twoFactor: false });
              reset();
            } else {
              setCodes((await api.newRecoveryCodes(password)).recoveryCodes);
              setStage('codes');
            }
            setPassword('');
          });
        }}>
          <label>Confirm your password<input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required autoFocus /></label>
          <div className="actions">
            <button className={stage === 'disable' ? 'danger' : 'primary'} disabled={busy}>{stage === 'disable' ? 'Turn off two-step verification' : 'Continue'}</button>
            <button type="button" className="ghost" onClick={reset}>Cancel</button>
          </div>
        </form>
      )}

      {stage === 'scan' && enrollment && (
        <form className="enroll" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void run(async () => {
            setCodes((await api.confirmTwoFactor(code)).recoveryCodes);
            onUserChanged({ ...user, twoFactor: true });
            setStage('codes');
          });
        }}>
          <QrCode text={enrollment.uri} />
          <div className="stack">
            <p><strong>1.</strong> Scan this code with your authenticator app. On this phone? <a className="text-link" href={enrollment.uri}>Open in your app</a>.</p>
            <p className="small muted">Or type this key: <code className="mono break">{enrollment.secret.match(/.{1,4}/g)?.join(' ')}</code></p>
            <label><span><strong>2.</strong> Enter the 6-digit code it shows</span>
              <input value={code} onChange={event => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="mono code-input" required autoFocus />
            </label>
            <div className="actions">
              <button className="primary" disabled={busy}>Turn on</button>
              <button type="button" className="ghost" onClick={reset}>Cancel</button>
            </div>
          </div>
        </form>
      )}

      {stage === 'codes' && <RecoveryCodes codes={codes} onDone={reset} />}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function describeDevice(agent: string | null): string {
  if (!agent) return 'Unknown device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(agent) ? 'iOS' : /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows' : /Mac OS X/.test(agent) ? 'macOS' : /CrOS/.test(agent) ? 'ChromeOS' : /Linux/.test(agent) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function Sessions() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => api.sessions().then(setSessions, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  const act = (action: () => Promise<unknown>) => void action().then(load, caught => setError((caught as Error).message));
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Where you're signed in</h2>
        {sessions.length > 1 && <button onClick={() => act(api.endOtherSessions)}>Sign out everywhere else</button>}
      </div>
      <ul className="session-list">
        {sessions.map(session => (
          <li key={session.id}>
            <div>
              <strong>{describeDevice(session.userAgent)}</strong> {session.current && <span className="pill good">This device</span>}
              <div className="muted small">{session.ip ?? 'Unknown address'} · last active {new Date(session.lastSeenAt).toLocaleString()} · signed in {new Date(session.createdAt).toLocaleDateString()}</div>
            </div>
            {!session.current && <button className="ghost small" onClick={() => act(() => api.endSession(session.id))}>Sign out</button>}
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (next !== confirm) {
      setMessage({ ok: false, text: "The new passwords don't match." });
      return;
    }
    api.changePassword(current, next).then(
      () => {
        setMessage({ ok: true, text: 'Password changed. Your other devices were signed out.' });
        setCurrent('');
        setNext('');
        setConfirm('');
      },
      caught => setMessage({ ok: false, text: (caught as Error).message }),
    );
  };
  return (
    <section className="panel">
      <h2><Icon name="key" size={20} /> Password</h2>
      <form className="form-grid" onSubmit={submit}>
        <label>Current password<input type="password" value={current} onChange={event => setCurrent(event.target.value)} autoComplete="current-password" required /></label>
        <label>New password<input type="password" value={next} onChange={event => setNext(event.target.value)} autoComplete="new-password" minLength={10} required /></label>
        <label>Confirm new password<input type="password" value={confirm} onChange={event => setConfirm(event.target.value)} autoComplete="new-password" minLength={10} required /></label>
        <div><button className="primary">Change password</button></div>
      </form>
      {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
    </section>
  );
}

export function SecuritySettings({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  return (
    <>
      <TwoFactor user={user} onUserChanged={onUserChanged} />
      <PasswordForm />
      <Sessions />
    </>
  );
}
