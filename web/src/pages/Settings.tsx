/** Settings, as a sidebar of tabs: personal ones for everyone, server ones for admins. */
import type { User } from '../api';
import { Icon, type IconName } from '../components/Icon';
import { Link } from '../router';
import { ActivitySettings, LibrarySettings, SecurityLog, UserSettings } from './settings/Admin';
import { AppearanceSettings, PlaybackSettings } from './settings/Personal';
import { SecuritySettings } from './settings/Security';

interface Tab {
  id: string;
  label: string;
  icon: IconName;
  admin?: boolean;
}

const TABS: Tab[] = [
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'playback', label: 'Playback', icon: 'sliders' },
  { id: 'security', label: 'Account & security', icon: 'shield' },
  { id: 'libraries', label: 'Libraries', icon: 'library', admin: true },
  { id: 'users', label: 'Users', icon: 'user', admin: true },
  { id: 'activity', label: 'Activity', icon: 'activity', admin: true },
  { id: 'log', label: 'Security log', icon: 'key', admin: true },
];

export function SettingsPage({ user, tab, metadataEnabled, onUserChanged }: { user: User; tab: string; metadataEnabled: boolean; onUserChanged: (user: User) => void }) {
  const tabs = TABS.filter(entry => !entry.admin || user.isAdmin);
  const current = tabs.find(entry => entry.id === tab) ?? tabs[0]!;
  let content;
  switch (current.id) {
    case 'playback': content = <PlaybackSettings />; break;
    case 'security': content = <SecuritySettings user={user} onUserChanged={onUserChanged} />; break;
    case 'libraries': content = <LibrarySettings metadataEnabled={metadataEnabled} />; break;
    case 'users': content = <UserSettings me={user} />; break;
    case 'activity': content = <ActivitySettings />; break;
    case 'log': content = <SecurityLog />; break;
    default: content = <AppearanceSettings />;
  }
  return (
    <div className="settings">
      <aside className="settings-nav" aria-label="Settings sections">
        <h1>Settings</h1>
        <div className="settings-group">You</div>
        {tabs.filter(entry => !entry.admin).map(entry => (
          <Link key={entry.id} to={`/settings/${entry.id}`} className={entry.id === current.id ? 'active' : ''}><Icon name={entry.icon} size={18} /> {entry.label}</Link>
        ))}
        {user.isAdmin && <div className="settings-group">Server</div>}
        {tabs.filter(entry => entry.admin).map(entry => (
          <Link key={entry.id} to={`/settings/${entry.id}`} className={entry.id === current.id ? 'active' : ''}><Icon name={entry.icon} size={18} /> {entry.label}</Link>
        ))}
      </aside>
      <div className="settings-content">{content}</div>
    </div>
  );
}
