/**
 * Your profile: the avatar people see in the profile picker, and an optional
 * PIN that has to be entered before anyone switches to you on a shared device.
 */
import { type FormEvent, useState } from 'react';
import { api, AVATAR_COLORS, AVATAR_EMOJI, type Avatar as AvatarChoice, type User } from '../../api';
import { Avatar } from '../../components/Avatar';
import { Row, Section } from '../../components/Sheet';

function AvatarPicker({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  const [error, setError] = useState('');
  const save = (avatar: AvatarChoice) => {
    setError('');
    onUserChanged({ ...user, avatar });
    api.setAvatar(avatar).catch((caught: Error) => {
      setError(caught.message);
      onUserChanged(user);
    });
  };
  return (
    <Section title="Avatar">
      <Row label="Preview" note="Shown in the profile picker and the top bar.">
        <Avatar avatar={user.avatar} name={user.username} size={64} />
      </Row>
      <Row label="Color">
        <div className="swatches" role="radiogroup" aria-label="Avatar color">
          {AVATAR_COLORS.map(color => (
            <button key={color} role="radio" className={user.avatar.color === color ? 'swatch active' : 'swatch'} style={{ background: color }} onClick={() => save({ ...user.avatar, color })} aria-label={`Color ${color}`} aria-checked={user.avatar.color === color} />
          ))}
        </div>
      </Row>
      <Row label="Picture" note="Or just your initial.">
        <div className="emoji-grid" role="radiogroup" aria-label="Avatar picture">
          <button role="radio" className={user.avatar.emoji === null ? 'emoji active' : 'emoji'} onClick={() => save({ ...user.avatar, emoji: null })} aria-checked={user.avatar.emoji === null} aria-label="Initial">
            {user.username.slice(0, 1).toUpperCase()}
          </button>
          {AVATAR_EMOJI.map(emoji => (
            <button key={emoji} role="radio" className={user.avatar.emoji === emoji ? 'emoji active' : 'emoji'} onClick={() => save({ ...user.avatar, emoji })} aria-checked={user.avatar.emoji === emoji}>{emoji}</button>
          ))}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </Row>
    </Section>
  );
}

function PinSettings({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  const [editing, setEditing] = useState<'set' | 'remove' | null>(null);
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setEditing(null);
    setPin('');
    setPassword('');
    setError('');
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    api.setPin(password, editing === 'remove' ? null : pin).then(
      updated => {
        onUserChanged({ ...user, pin: updated.pin });
        reset();
      },
      (caught: Error) => setError(caught.message),
    ).finally(() => setBusy(false));
  };

  return (
    <Section title="Profile PIN">
      <Row label="Status" note={<>Asked for before anyone switches to your profile on a shared device. {user.isAdmin && <strong>Recommended for admins.</strong>}</>}>
        <span className="status-line">
          <span className={user.pin ? 'status on' : 'status'}>{user.pin ? 'On' : 'Off'}</span>
          {!editing && (
            user.pin ? (
              <span className="text-actions">
                <button className="link-button" onClick={() => setEditing('set')}>Change</button>
                <button className="link-button danger" onClick={() => setEditing('remove')}>Remove</button>
              </span>
            ) : <button className="primary small" onClick={() => setEditing('set')}>Set a PIN</button>
          )}
        </span>
      </Row>
      {editing && (
        <Row label={editing === 'remove' ? 'Confirm password' : 'New PIN'} note={editing === 'set' ? '4 to 8 digits, then your password to confirm.' : undefined} htmlFor="pin-field">
          <form className="inline" onSubmit={submit}>
            {editing === 'set' && (
              <input id="pin-field" className="mono pin-input" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" maxLength={8} placeholder="PIN"
                value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} required autoFocus />
            )}
            <input id={editing === 'remove' ? 'pin-field' : undefined} type="password" placeholder="Password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required autoFocus={editing === 'remove'} aria-label="Your password" />
            <button className={editing === 'remove' ? 'danger' : 'primary'} disabled={busy}>{editing === 'remove' ? 'Remove PIN' : 'Save PIN'}</button>
            <button type="button" className="link-button" onClick={reset}>Cancel</button>
          </form>
          {error && <p className="error" role="alert">{error}</p>}
        </Row>
      )}
    </Section>
  );
}

export function ProfileSettings({ user, onUserChanged }: { user: User; onUserChanged: (user: User) => void }) {
  return (
    <>
      <AvatarPicker user={user} onUserChanged={onUserChanged} />
      <PinSettings user={user} onUserChanged={onUserChanged} />
    </>
  );
}
