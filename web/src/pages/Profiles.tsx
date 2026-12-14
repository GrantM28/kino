/**
 * "Who's watching?": everyone signed in on this device, one tap to switch.
 * Profiles with a PIN ask for it first; Manage removes a profile from this
 * device (which signs it out here) and Add profile opens the sign-in form.
 */
import { type FormEvent, useState } from 'react';
import { api, type Profile } from '../api';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PosterWall } from '../components/PosterWall';

export function ProfilesPage({ profiles, onSwitched, onAdd, onChanged }: {
  profiles: Profile[];
  onSwitched: () => void;
  onAdd: () => void;
  onChanged: () => void;
}) {
  const [locked, setLocked] = useState<Profile | null>(null);
  const [pin, setPin] = useState('');
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (caught) {
      setError((caught as Error).message);
      setPin('');
      // The fifth wrong PIN removes the profile; show what is left.
      if (/password/.test((caught as Error).message)) {
        setLocked(null);
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const choose = (profile: Profile) => {
    if (managing) {
      if (confirm(`Remove ${profile.username} from this device? They'll need their password to come back.`)) void run(async () => { await api.removeProfile(profile.id); onChanged(); });
    } else if (profile.pin && !profile.active) {
      setLocked(profile);
      setPin('');
      setError('');
    } else void run(async () => { await api.switchProfile(profile.id); onSwitched(); });
  };

  const unlock = (event: FormEvent) => {
    event.preventDefault();
    if (locked) void run(async () => { await api.switchProfile(locked.id, pin); onSwitched(); });
  };

  if (locked) {
    return (
      <div className="profiles">
        <form className="profiles-pin" onSubmit={unlock}>
          <Avatar avatar={locked.avatar} name={locked.username} size={96} />
          <h1>{locked.username}</h1>
          <p className="muted">Enter the PIN for this profile.</p>
          <input
            className="mono code-input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]{4,8}"
            maxLength={8}
            value={pin}
            onChange={event => setPin(event.target.value.replace(/\D/g, ''))}
            aria-label={`PIN for ${locked.username}`}
            autoFocus
            required
          />
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary wide" disabled={busy || pin.length < 4}>{busy ? 'Checking…' : 'Unlock'}</button>
          <button type="button" className="link-button" onClick={() => { setLocked(null); setError(''); }}>Back to profiles</button>
        </form>
      </div>
    );
  }

  return (
    <div className="profiles">
      <PosterWall className="in-profiles" />
      <div className="brand big"><span className="brand-mark"><Icon name="play" size={18} /></span>Kino</div>
      <h1>{managing ? 'Remove a profile' : "Who's watching?"}</h1>
      <ul className="profile-grid">
        {profiles.map(profile => (
          <li key={profile.id}>
            <button className={managing ? 'profile-tile managing' : 'profile-tile'} onClick={() => choose(profile)} disabled={busy} aria-label={managing ? `Remove ${profile.username}` : `Watch as ${profile.username}`}>
              <span className="profile-face">
                <Avatar avatar={profile.avatar} name={profile.username} size={112} />
                {managing && <span className="profile-badge"><Icon name="close" size={28} /></span>}
                {!managing && profile.pin && !profile.active && <span className="profile-lock" title="Needs a PIN"><Icon name="lock" size={13} /></span>}
              </span>
              <span className="profile-name">{profile.username}</span>
            </button>
          </li>
        ))}
        {!managing && profiles.length < 8 && (
          <li>
            <button className="profile-tile" onClick={onAdd} disabled={busy}>
              <span className="profile-face add"><Icon name="plus" size={40} /></span>
              <span className="profile-name">Add profile</span>
            </button>
          </li>
        )}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="profiles-manage" onClick={() => setManaging(!managing)}>{managing ? 'Done' : 'Manage profiles'}</button>
    </div>
  );
}
