/**
 * The app shell: checks whether the server needs first-run setup or a
 * sign-in, offers the profile picker when people are remembered on this
 * device, applies the user's preferences, then routes between pages under a
 * shared navigation bar. The player takes the whole screen without the bar.
 */
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { api, type Preferences, type Profile, setUnauthorizedHandler, type Status, type User } from './api';
import { AudioPlayerProvider, NowPlayingBar, useAudioPlayer } from './components/AudioPlayer';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NavBar } from './components/NavBar';
import { AuthPage } from './pages/Auth';
import { DetailPage } from './pages/Detail';
import { HomePage } from './pages/Home';
import { LibraryPage } from './pages/Library';
import { ProfilesPage } from './pages/Profiles';
import { applyPreferences, PreferencesProvider } from './prefs';
import { LivePage, LivePlayer } from './pages/Live';
import { focusPageSoon } from './remote';
import { navigate, usePath } from './router';

// Pages most visits never open are loaded when first needed, so the first load is smaller.
const loadPlayer = () => import('./pages/Player');
const PlayerPage = lazy(() => loadPlayer().then(module => ({ default: module.PlayerPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then(module => ({ default: module.SettingsPage })));
const BookPage = lazy(() => import('./pages/Audiobooks').then(module => ({ default: module.BookPage })));
const CollectionPage = lazy(() => import('./pages/Collection').then(module => ({ default: module.CollectionPage })));
const CollectionsPage = lazy(() => import('./pages/Collection').then(module => ({ default: module.CollectionsPage })));
const AlbumPage = lazy(() => import('./pages/Music').then(module => ({ default: module.AlbumPage })));
const ArtistPage = lazy(() => import('./pages/Music').then(module => ({ default: module.ArtistPage })));
const PersonPage = lazy(() => import('./pages/Person').then(module => ({ default: module.PersonPage })));
const SearchPage = lazy(() => import('./pages/Search').then(module => ({ default: module.SearchPage })));

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [adding, setAdding] = useState(false);
  usePrefetchPlayer();
  const location = usePath();
  const path = location.split('?')[0]!;
  // With a remote, each page starts with its first control focused.
  useEffect(() => focusPageSoon(), [location]);

  const refresh = useCallback(() => {
    api.status().then(
      next => {
        // Signed out, the server only knows defaults; keep this browser's last look.
        if (next.user) applyPreferences(next.preferences);
        setStatus(next);
      },
      () => setError("Can't reach the Kino server."),
    );
  }, []);

  useEffect(() => {
    refresh();
    setUnauthorizedHandler(() => setStatus(current => (current ? { ...current, user: null } : current)));
  }, [refresh]);

  const signedOut = !!status && !status.needsSetup && !status.user;
  const loadProfiles = useCallback(() => {
    api.profiles().then(setProfiles, () => setProfiles([]));
  }, []);
  useEffect(() => {
    if (signedOut) loadProfiles();
    else setProfiles(null);
  }, [signedOut, loadProfiles]);

  const switched = () => {
    setAdding(false);
    navigate('/', true);
    refresh();
  };

  if (error) return <div className="center-screen"><p className="error">{error}</p><button onClick={() => window.location.reload()}>Retry</button></div>;
  if (!status || (signedOut && !profiles)) return <div className="center-screen"><div className="spinner" /></div>;
  if (signedOut && profiles!.length && !adding) return <ProfilesPage profiles={profiles!} onSwitched={switched} onAdd={() => setAdding(true)} onChanged={loadProfiles} />;
  if (status.needsSetup || !status.user) {
    return (
      <AuthPage
        mode={status.needsSetup ? 'setup' : 'login'}
        onCancel={profiles?.length ? () => setAdding(false) : undefined}
        onSignedIn={(user: User, preferences: Preferences) => {
          setAdding(false);
          applyPreferences(preferences);
          setStatus({ ...status, needsSetup: false, user, preferences });
        }}
      />
    );
  }

  const user = status.user;
  const id = (prefix: string) => Number(path.slice(prefix.length));
  let page;
  if (path.startsWith('/live/watch/')) page = <LivePlayer key={path} channelId={id('/live/watch/')} />;
  else if (path.startsWith('/live/recording/')) page = <LivePlayer key={path} recordingId={id('/live/recording/')} />;
  else if (path === '/live' || path === '/live/recordings') page = <LivePage tab={path === '/live' ? 'guide' : 'recordings'} />;
  else if (path.startsWith('/watch/')) page = <PlayerPage key={location} id={id('/watch/')} isAdmin={user.isAdmin} />;
  else if (path.startsWith('/library/')) page = <LibraryPage key={path} id={id('/library/')} />;
  else if (path.startsWith('/collection/')) page = <CollectionPage key={path} id={id('/collection/')} />;
  else if (path === '/collections') page = <CollectionsPage />;
  else if (path.startsWith('/person/')) page = <PersonPage key={path} id={id('/person/')} />;
  else if (path.startsWith('/album/')) page = <AlbumPage key={path} id={id('/album/')} isAdmin={user.isAdmin} />;
  else if (path.startsWith('/artist/')) page = <ArtistPage key={path} id={id('/artist/')} />;
  else if (path.startsWith('/book/')) page = <BookPage key={path} id={id('/book/')} isAdmin={user.isAdmin} />;
  else if (path.startsWith('/item/')) page = <DetailPage key={path} id={id('/item/')} user={user} />;
  else if (path === '/search') page = <SearchPage key={location} />;
  // A kids profile has no Live TV or settings; those links go Home.
  else if (user.kids && (path.startsWith('/live') || path.startsWith('/settings'))) page = <HomePage user={user} />;
  else if (path.startsWith('/settings')) page = <SettingsPage user={user} tab={path.split('/')[2] ?? ''} metadataEnabled={status.metadataEnabled} onUserChanged={updated => setStatus({ ...status, user: updated })} />;
  else page = <HomePage user={user} />;

  return (
    <PreferencesProvider key={user.id} initial={status.preferences}>
      <AudioPlayerProvider key={user.id} userId={user.id}>
        {(path.startsWith('/watch/') || path.startsWith('/live/watch/') || path.startsWith('/live/recording/')) ? (
          <>
            <PauseAudio />
            <ErrorBoundary key={location}><Suspense fallback={<PageLoading />}>{page}</Suspense></ErrorBoundary>
          </>
        ) : (
          <>
            <a href="#main" className="skip-link">Skip to content</a>
            <NavBar user={user} onSignedOut={() => setStatus({ ...status, user: null })} onAddProfile={() => { setAdding(true); setStatus({ ...status, user: null }); }} />
            <main id="main" className="page"><ErrorBoundary key={location}><Suspense fallback={<PageLoading />}>{page}</Suspense></ErrorBoundary></main>
            <NowPlayingBar />
          </>
        )}
      </AudioPlayerProvider>
    </PreferencesProvider>
  );
}

function PageLoading() {
  return <div className="page-loading"><div className="spinner" /></div>;
}

/** Once the app is idle, the player is fetched ahead, so pressing Play doesn't wait for it. */
function usePrefetchPlayer() {
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((callback: () => void) => window.setTimeout(callback, 2000));
    idle(() => void loadPlayer().catch(() => {}));
  }, []);
}

/** Music or a book stops when a video starts. */
function PauseAudio() {
  const { pause } = useAudioPlayer();
  useEffect(() => pause(), [pause]);
  return null;
}
