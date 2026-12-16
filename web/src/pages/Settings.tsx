/**
 * Settings: a sidebar of sections beside the chosen one, like a server
 * dashboard. Admins see the Dashboard first, then their own settings (You),
 * then the server's (Server); everyone else sees only their own. On narrow
 * screens the sidebar becomes a row of tabs above the content.
 */
import { useEffect, useRef } from 'react';
import type { User } from '../api';
import { Icon, type IconName } from '../components/Icon';
import { Link } from '../router';
import { LibrarySettings, SecurityLog, UserSettings } from './settings/Admin';
import { HistorySettings } from './settings/History';
import { DashboardSettings } from './settings/Dashboard';
import { AppearanceSettings, PlaybackSettings } from './settings/Personal';
import { ProfileSettings } from './settings/Profile';
import { SecuritySettings } from './settings/Security';
import { LiveTvSettings } from './settings/LiveTv';
import { ConversionSettings, MetadataSettings } from './settings/Server';
import { HealthSettings } from './settings/Health';
import { NotificationSettings } from './settings/Notifications';

interface Tab {
  id: string;
  label: string;
  icon: IconName;
  group: 'top' | 'you' | 'server';
  /** One line under the page title. */
  blurb: string;
}

const TABS: Tab[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'activity', group: 'top', blurb: 'What the server is doing, who is watching, and how your libraries are doing.' },
  { id: 'profile', label: 'Profile', icon: 'user', group: 'you', blurb: 'Your name and avatar, and a PIN for your profile.' },
  { id: 'appearance', label: 'Appearance', icon: 'palette', group: 'you', blurb: 'Theme, accent color, poster size and the rows on Home.' },
  { id: 'playback', label: 'Playback', icon: 'sliders', group: 'you', blurb: 'Quality, languages, subtitles and what plays next.' },
  { id: 'history', label: 'Watch history', icon: 'list', group: 'you', blurb: 'What you have watched, and how much.' },
  { id: 'notifications', label: 'Notifications', icon: 'info', group: 'you', blurb: 'Notifications on this device for new episodes and finished recordings.' },
  { id: 'security', label: 'Account & security', icon: 'shield', group: 'you', blurb: 'Password, two-step verification and where you are signed in.' },
  { id: 'libraries', label: 'Libraries', icon: 'library', group: 'server', blurb: 'Media folders, scanning, and when Kino looks for new files.' },
  { id: 'metadata', label: 'Metadata', icon: 'database', group: 'server', blurb: 'Where artwork and details come from, API keys, and subtitles online.' },
  { id: 'conversion', label: 'Conversion', icon: 'cpu', group: 'server', blurb: 'Video conversion, seek-bar thumbnails and intro detection.' },
  { id: 'livetv', label: 'Live TV', icon: 'broadcast', group: 'server', blurb: 'Tuners, the TV guide, and which channels show.' },
  { id: 'users', label: 'Users', icon: 'users', group: 'server', blurb: 'Who can sign in, what each person may watch, and admins.' },
  { id: 'health', label: 'Health', icon: 'alert', group: 'server', blurb: 'Disk space, files that won’t play, failed recordings, the GPU, and backups.' },
  { id: 'log', label: 'Security log', icon: 'key', group: 'server', blurb: 'Sign-ins, failed attempts and changes to accounts and settings.' },
];

/** Older links that now land elsewhere. */
const MOVED: Record<string, string> = { activity: 'conversion' };

const GROUPS: { id: Tab['group']; label: string | null }[] = [
  { id: 'top', label: null },
  { id: 'you', label: 'You' },
  { id: 'server', label: 'Server' },
];

export function SettingsPage({ user, tab, metadataEnabled, onUserChanged }: { user: User; tab: string; metadataEnabled: boolean; onUserChanged: (user: User) => void }) {
  const tabs = TABS.filter(entry => entry.group === 'you' || user.isAdmin);
  const wanted = MOVED[tab] ?? tab;
  // Admins land on the dashboard; everyone else on Appearance.
  const current = tabs.find(entry => entry.id === wanted) ?? tabs.find(entry => entry.id === (user.isAdmin ? 'dashboard' : 'appearance'))!;
  // On a phone the sections are a scrolling row; keep the open one in view.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current?.querySelector('a.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [current.id]);
  let content;
  switch (current.id) {
    case 'dashboard': content = <DashboardSettings />; break;
    case 'profile': content = <ProfileSettings user={user} onUserChanged={onUserChanged} />; break;
    case 'playback': content = <PlaybackSettings />; break;
    case 'history': content = <HistorySettings me={user} />; break;
    case 'notifications': content = <NotificationSettings />; break;
    case 'health': content = <HealthSettings />; break;
    case 'security': content = <SecuritySettings user={user} onUserChanged={onUserChanged} />; break;
    case 'libraries': content = <LibrarySettings metadataEnabled={metadataEnabled} />; break;
    case 'metadata': content = <MetadataSettings />; break;
    case 'conversion': content = <ConversionSettings />; break;
    case 'livetv': content = <LiveTvSettings />; break;
    case 'users': content = <UserSettings me={user} />; break;
    case 'log': content = <SecurityLog />; break;
    default: content = <AppearanceSettings />;
  }
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings sections" ref={nav}>
        {GROUPS.map(group => {
          const entries = tabs.filter(entry => entry.group === group.id);
          if (!entries.length) return null;
          return (
            <div key={group.id} className="settings-nav-group">
              {group.label && user.isAdmin && <span className="settings-nav-label">{group.label}</span>}
              {entries.map(entry => (
                <Link key={entry.id} to={`/settings/${entry.id}`} className={entry.id === current.id ? 'active' : ''}>
                  <Icon name={entry.icon} size={17} /> {entry.label}
                </Link>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="settings-main">
        <header className="settings-head">
          <h1>{current.label}</h1>
          <p className="muted">{current.blurb}</p>
        </header>
        <div className="settings-content" key={current.id}>{content}</div>
      </div>
    </div>
  );
}
