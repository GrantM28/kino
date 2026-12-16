/**
 * Top navigation: home, each library, search, and an account menu with
 * settings, profile switching and sign-out. Turns solid once the page scrolls, and collapses the
 * library links into a menu on narrow screens.
 */
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api, type Library, type User } from '../api';
import { canPrompt, isInstalled, isIos, onInstallChange, promptInstall } from '../install';
import { Link, navigate, usePath } from '../router';
import { Avatar } from './Avatar';
import { Icon } from './Icon';

/** Fired after a library is added or removed so the navigation lists it. */
export const LIBRARIES_CHANGED = 'kino:libraries-changed';


const LIBRARY_ICONS = { movies: 'film', shows: 'tv', music: 'audio', audiobooks: 'headphones' } as const;
export function NavBar({ user, onSignedOut, onAddProfile }: { user: User; onSignedOut: () => void; onAddProfile: () => void }) {
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [hasCollections, setHasCollections] = useState(false);
  const [hasLive, setHasLive] = useState(false);
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get('q') ?? '');
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [installable, setInstallable] = useState(canPrompt);
  const [iosHint, setIosHint] = useState(false);
  useEffect(() => onInstallChange(() => setInstallable(canPrompt())), []);
  const menu = useRef<HTMLDivElement>(null);
  const path = usePath().split('?')[0]!;

  useEffect(() => {
    const load = () => {
      api.libraries().then(setLibraries, () => {});
      api.collections().then(list => setHasCollections(list.length > 0), () => {});
      api.liveStatus().then(live => setHasLive(live.available), () => {});
    };
    void load();
    window.addEventListener(LIBRARIES_CHANGED, load);
    return () => window.removeEventListener(LIBRARIES_CHANGED, load);
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    setMobileOpen(false);
  }, [path]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuOpen]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (query.trim()) navigate(`/search?q=${encodeURIComponent(query.trim())}`);
  };

  const signOut = async () => {
    await api.logout().catch(() => {});
    onSignedOut();
    navigate('/', true);
  };

  const switchProfile = async (add: boolean) => {
    await api.leaveProfile().catch(() => {});
    navigate('/', true);
    if (add) onAddProfile();
    else onSignedOut();
  };

  const links = (
    <>
      <Link to="/" className={path === '/' ? 'active' : ''}><Icon name="home" size={17} /> Home</Link>
      {libraries.map(library => (
        <Link key={library.id} to={`/library/${library.id}`} className={path.split('?')[0] === `/library/${library.id}` ? 'active' : ''}>
          <Icon name={LIBRARY_ICONS[library.kind]} size={17} /> {library.name}
        </Link>
      ))}
      {hasLive && !user.kids && <Link to="/live" className={path.startsWith('/live') ? 'active' : ''}><Icon name="broadcast" size={17} /> Live TV</Link>}
      {hasCollections && <Link to="/collections" className={path.startsWith('/collection') ? 'active' : ''}><Icon name="library" size={17} /> Collections</Link>}
    </>
  );

  return (
    <header className={scrolled ? 'nav solid' : 'nav'}>
      <button className="icon-button nav-burger" aria-label="Menu" aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}><Icon name="menu" /></button>
      <Link to="/" className="brand"><span className="brand-mark"><Icon name="play" size={14} /></span>Kino</Link>
      <nav className="nav-links" aria-label="Libraries">{links}</nav>
      {mobileOpen && <nav className="nav-mobile" aria-label="Libraries">{links}</nav>}
      <form className="nav-search" onSubmit={submit} role="search">
        <Icon name="search" size={16} />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search titles" aria-label="Search titles" />
      </form>
      <div className="nav-account" ref={menu}>
        <button className="avatar" aria-label="Account menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          <Avatar avatar={user.avatar} name={user.username} size={30} />
        </button>
        {menuOpen && (
          <div className="menu" role="menu">
            <div className="menu-header with-avatar">
              <Avatar avatar={user.avatar} name={user.username} size={36} />
              <span>
                <strong>{user.username}</strong>
                <span className="muted small">{user.isAdmin ? 'Admin' : user.kids ? 'Kids' : 'Member'}{user.twoFactor ? ' · 2FA on' : ''}</span>
              </span>
            </div>
            <button role="menuitem" onClick={() => void switchProfile(false)}><Icon name="users" size={17} /> Switch profile</button>
            {!user.kids && <button role="menuitem" onClick={() => void switchProfile(true)}><Icon name="plus" size={17} /> Add profile</button>}
            <span className="menu-rule" aria-hidden="true" />
            {/* A kids profile has no settings. Everyone else's live in the tabs there: appearance, playback, account, and the server's settings. */}
            {!user.kids && <Link to="/settings/profile"><Icon name="user" size={17} /> Profile</Link>}
            {user.kids ? null : user.isAdmin
              ? <Link to="/settings/dashboard"><Icon name="activity" size={17} /> Dashboard</Link>
              : <Link to="/settings/appearance"><Icon name="settings" size={17} /> Settings</Link>}
            {!isInstalled() && (installable || isIos()) && (
              <button role="menuitem" onClick={() => (installable ? void promptInstall() : setIosHint(!iosHint))}><Icon name="plus" size={17} /> Install app</button>
            )}
            {iosHint && <p className="menu-hint">In Safari, tap Share, then <strong>Add to Home Screen</strong>.</p>}
            <button role="menuitem" onClick={signOut}><Icon name="logout" size={17} /> Sign out</button>
          </div>
        )}
      </div>
    </header>
  );
}
