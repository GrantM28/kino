/**
 * Your account: password, two-step verification (QR code for authenticator
 * apps, one-time recovery codes), and the devices that are signed in.
 */
import qrcode from 'qrcode-generator';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { api, type SessionInfo, type User } from '../../api';
import { Actions, Row, Section } from '../../components/Sheet';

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
      <strong>Recovery codes — shown once</strong>
      <p className="small muted">Each one signs you in once if you lose your phone.</p>
      <ol className="recovery-codes">{codes.map(code => <li key={code} className="mono">{code}</li>)}</ol>
      <div className="actions">
        <button className="primary" onClick={onDone}>Done, I saved them</button>
        <button onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
        <button onClick={download}>Download .txt</button>
      </div>
    </div>
  );
}

type Stage = 'idle' | 'password' | 'scan' | 'codes' | 'disable' | 'regenerate';

function TwoStep({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  const [stage, setStage] = useState<Stage>('idle');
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

  const confirmPassword = (event: FormEvent) => {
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
  };

  return (
    <Section title="Two-step verification">
      <Row label="Status" note="A code from an authenticator app, asked for after your password.">
        <span className="status-line">
          <span className={user.twoFactor ? 'status on' : 'status'}>{user.twoFactor ? 'On' : 'Off'}</span>
          {stage === 'idle' && (
            user.twoFactor ? (
              <Actions>
                <button className="link-button" onClick={() => setStage('regenerate')}>New recovery codes</button>
                <button className="link-button danger" onClick={() => setStage('disable')}>Turn off</button>
              </Actions>
            ) : <button className="primary small" onClick={() => setStage('password')}>Turn on</button>
          )}
        </span>
      </Row>

      {(stage === 'password' || stage === 'disable' || stage === 'regenerate') && (
        <Row label="Confirm password" htmlFor="twostep-password">
          <form className="inline" onSubmit={confirmPassword}>
            <input id="twostep-password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required autoFocus />
            <button className={stage === 'disable' ? 'danger' : 'primary'} disabled={busy}>{stage === 'disable' ? 'Turn off' : 'Continue'}</button>
            <button type="button" className="link-button" onClick={reset}>Cancel</button>
          </form>
        </Row>
      )}

      {stage === 'scan' && enrollment && (
        <Row label="Scan" note={<>Or enter the key by hand. On this phone? <a className="text-link" href={enrollment.uri}>Open in app</a></>}>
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
              <code className="mono break">{enrollment.secret.match(/.{1,4}/g)?.join(' ')}</code>
              <label htmlFor="twostep-code">6-digit code from the app</label>
              <input id="twostep-code" value={code} onChange={event => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="mono code-input" required autoFocus />
              <div className="actions">
                <button className="primary" disabled={busy}>Turn on</button>
                <button type="button" className="link-button" onClick={reset}>Cancel</button>
              </div>
            </div>
          </form>
        </Row>
      )}

      {stage === 'codes' && <RecoveryCodes codes={codes} onDone={reset} />}
      {error && <p className="error" role="alert">{error}</p>}
    </Section>
  );
}

function describeDevice(agent: string | null): string {
  if (!agent) return 'Unknown device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(agent) ? 'iOS' : /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows' : /Mac OS X/.test(agent) ? 'macOS' : /CrOS/.test(agent) ? 'ChromeOS' : /Linux/.test(agent) ? 'Linux' : '';
  return os ? `${browser}, ${os}` : browser;
}

const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Sessions() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => api.sessions().then(setSessions, caught => setError((caught as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  const act = (action: () => Promise<unknown>) => void action().then(load, caught => setError((caught as Error).message));
  return (
    <Section title="Signed-in devices" aside={sessions.length > 1 ? <button className="link-button danger" onClick={() => act(api.endOtherSessions)}>Sign out all others</button> : undefined}>
      <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Device</th><th>Address</th><th>Last active</th><th>Signed in</th><th /></tr></thead>
          <tbody>
            {sessions.map(session => (
              <tr key={session.id}>
                <td>{describeDevice(session.userAgent)}{session.current && <span className="pill">This device</span>}</td>
                <td className="mono">{session.ip ?? '—'}</td>
                <td>{when(session.lastSeenAt)}</td>
                <td>{when(session.createdAt)}</td>
                <td className="right">{!session.current && <button className="link-button" onClick={() => act(() => api.endSession(session.id))}>Sign out</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="error">{error}</p>}
    </Section>
  );
}

function Password() {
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
        setMessage({ ok: true, text: 'Changed. Your other devices were signed out.' });
        setCurrent('');
        setNext('');
        setConfirm('');
      },
      caught => setMessage({ ok: false, text: (caught as Error).message }),
    );
  };
  return (
    <Section title="Password">
      <form onSubmit={submit}>
        <Row label="Current password" htmlFor="pw-current"><input id="pw-current" type="password" value={current} onChange={event => setCurrent(event.target.value)} autoComplete="current-password" required /></Row>
        <Row label="New password" note="10 characters or more." htmlFor="pw-new"><input id="pw-new" type="password" value={next} onChange={event => setNext(event.target.value)} autoComplete="new-password" minLength={10} required /></Row>
        <Row label="Repeat new password" htmlFor="pw-confirm"><input id="pw-confirm" type="password" value={confirm} onChange={event => setConfirm(event.target.value)} autoComplete="new-password" minLength={10} required /></Row>
        <Row label=""><span className="status-line"><button className="primary">Change password</button>{message && <span className={message.ok ? 'success' : 'error'} role="status">{message.text}</span>}</span></Row>
      </form>
    </Section>
  );
}

export function SecuritySettings({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  return (
    <>
      <Section title="Account">
        <Row label="Username"><span className="mono">{user.username}</span></Row>
        <Row label="Role"><span>{user.isAdmin ? 'Admin' : 'Member'}</span></Row>
      </Section>
      <TwoStep user={user} onUserChanged={onUserChanged} />
      <Password />
      <Sessions />
    </>
  );
}
