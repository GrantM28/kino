/** Settings: a text tab bar (yours, then the server's for admins) over the chosen sheet. */
import type { User } from '../api';
import { Link } from '../router';
import { ActivitySettings, LibrarySettings, SecurityLog, UserSettings } from './settings/Admin';
import { AppearanceSettings, PlaybackSettings } from './settings/Personal';
import { DashboardSettings } from './settings/Dashboard';
import { ProfileSettings } from './settings/Profile';
import { SecuritySettings } from './settings/Security';

interface Tab {
  id: string;
  label: string;
  admin?: boolean;
}

const TABS: Tab[] = [
  { id: 'profile', label: 'Profile' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'playback', label: 'Playback' },
  { id: 'security', label: 'Account' },
  { id: 'dashboard', label: 'Dashboard', admin: true },
  { id: 'libraries', label: 'Libraries', admin: true },
  { id: 'users', label: 'Users', admin: true },
  { id: 'activity', label: 'Activity', admin: true },
  { id: 'log', label: 'Security log', admin: true },
];

export function SettingsPage({ user, tab, metadataEnabled, onUserChanged }: { user: User; tab: string; metadataEnabled: boolean; onUserChanged: (user: User) => void }) {
  const tabs = TABS.filter(entry => !entry.admin || user.isAdmin);
  // Admins land on the dashboard; everyone else on Appearance, as before there was a Profile tab.
  const current = tabs.find(entry => entry.id === tab) ?? (user.isAdmin ? tabs.find(entry => entry.id === 'dashboard')! : tabs[1]!);
  let content;
  switch (current.id) {
    case 'profile': content = <ProfileSettings user={user} onUserChanged={onUserChanged} />; break;
    case 'playback': content = <PlaybackSettings />; break;
    case 'security': content = <SecuritySettings user={user} onUserChanged={onUserChanged} />; break;
    case 'dashboard': content = <DashboardSettings />; break;
    case 'libraries': content = <LibrarySettings metadataEnabled={metadataEnabled} />; break;
    case 'users': content = <UserSettings me={user} />; break;
    case 'activity': content = <ActivitySettings />; break;
    case 'log': content = <SecurityLog />; break;
    default: content = <AppearanceSettings />;
  }
  const link = (entry: Tab) => (
    <Link key={entry.id} to={`/settings/${entry.id}`} className={entry.id === current.id ? 'active' : ''}>{entry.label}</Link>
  );
  return (
    <div className="settings">
      <header className="settings-head">
        <h1>{user.isAdmin ? 'Dashboard' : 'Settings'}</h1>
        <nav className="settings-tabs" aria-label="Settings sections">
          {/* For admins the dashboard comes first: it's where the menu's Dashboard link lands. */}
          {tabs.filter(entry => entry.id === 'dashboard').map(link)}
          {user.isAdmin && <span className="tab-divider" aria-hidden="true" />}
          {tabs.filter(entry => !entry.admin).map(link)}
          {user.isAdmin && <span className="tab-divider" aria-hidden="true" />}
          {tabs.filter(entry => entry.admin && entry.id !== 'dashboard').map(link)}
        </nav>
      </header>
      <div className="settings-content">{content}</div>
    </div>
  );
}
