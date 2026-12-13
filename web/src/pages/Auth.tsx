/**
 * First-run admin setup (which needs the setup code from the server log),
 * the sign-in form, and the two-factor code step that follows a correct
 * password on accounts that use it.
 */
import { type FormEvent, useState } from 'react';
import { api, type Preferences, type User } from '../api';
import { Icon } from '../components/Icon';
import { PosterWall } from '../components/PosterWall';

type Step = 'credentials' | 'two-factor';

export function AuthPage({ mode, onSignedIn, onCancel }: { mode: 'setup' | 'login'; onSignedIn: (user: User, preferences: Preferences) => void; onCancel?: () => void }) {
  const [step, setStep] = useState<Step>('credentials');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const setup = mode === 'setup';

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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (setup && password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    void run(async () => {
      if (setup) {
        const result = await api.setup(username, password, setupCode);
        onSignedIn(result.user, result.preferences);
        return;
      }
      const result = await api.login(username, password);
      if (result.twoFactorRequired) {
        setTicket(result.ticket);
        setStep('two-factor');
        setPassword('');
      } else onSignedIn(result.user, result.preferences);
    });
  };

  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        const result = await api.loginTwoFactor(ticket, code);
        onSignedIn(result.user, result.preferences);
      } catch (caught) {
        if (/expired|again/i.test((caught as Error).message) && /password/i.test((caught as Error).message)) {
          setStep('credentials');
          setCode('');
        }
        throw caught;
      }
    });
  };

  return (
    <div className="auth">
      <div className="auth-art" aria-hidden="true"><PosterWall className="in-auth" /></div>
      {step === 'credentials' ? (
        <form className="auth-card" onSubmit={submit}>
          <div className="brand big"><span className="brand-mark"><Icon name="play" size={18} /></span>Kino</div>
          <h1>{setup ? 'Set up your server' : onCancel ? 'Add a profile' : 'Welcome back'}</h1>
          <p className="muted">
            {setup ? 'Create the admin account. You can invite family and friends afterwards.' : onCancel ? 'Sign in once and this profile stays on this device for one-tap switching.' : 'Sign in to keep watching.'}
          </p>
          {setup && (
            <label>
              Setup code
              <input value={setupCode} onChange={event => setSetupCode(event.target.value)} placeholder="XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} required className="mono" />
              <span className="hint">Find it in the server log: <code>docker logs kino</code></span>
            </label>
          )}
          <label>
            Username
            <input value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" autoFocus={!setup} required maxLength={32} />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={setup ? 'new-password' : 'current-password'} required minLength={setup ? 10 : 1} />
            {setup && <span className="hint">At least 10 characters. A few random words make a strong one.</span>}
          </label>
          {setup && (
            <label>
              Confirm password
              <input type="password" value={confirm} onChange={event => setConfirm(event.target.value)} autoComplete="new-password" required minLength={10} />
            </label>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary wide" disabled={busy}>{busy ? 'One moment…' : setup ? 'Create admin account' : 'Sign in'}</button>
          {onCancel && <button type="button" className="link-button" onClick={onCancel}>Back to profiles</button>}
        </form>
      ) : (
        <form className="auth-card" onSubmit={submitCode}>
          <div className="brand big"><span className="brand-mark"><Icon name="shield" size={18} /></span>Kino</div>
          <h1>Two-step verification</h1>
          <p className="muted">{useRecovery ? 'Enter one of your recovery codes. Each works once.' : 'Enter the 6-digit code from your authenticator app.'}</p>
          <label>
            {useRecovery ? 'Recovery code' : 'Code'}
            <input
              value={code}
              onChange={event => setCode(event.target.value)}
              inputMode={useRecovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              pattern={useRecovery ? undefined : '[0-9 ]{6,7}'}
              placeholder={useRecovery ? 'xxxx-xxxx-xxxx' : '123456'}
              className="mono code-input"
              autoFocus
              required
            />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary wide" disabled={busy}>{busy ? 'Checking…' : 'Verify'}</button>
          <button type="button" className="link-button" onClick={() => { setUseRecovery(!useRecovery); setCode(''); }}>
            {useRecovery ? 'Use my authenticator app instead' : 'Lost your phone? Use a recovery code'}
          </button>
        </form>
      )}
    </div>
  );
}
