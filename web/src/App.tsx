/**
 * The app shell: checks whether the server needs first-run setup or a
 * sign-in, offers the profile picker when people are remembered on this
 * device, applies the user's preferences, then routes between pages under a
 * shared navigation bar. The player takes the whole screen without the bar.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, type Preferences, type Profile, setUnauthorizedHandler, type Status, type User } from './api';
import { AudioPlayerProvider, NowPlayingBar, useAudioPlayer } from './components/AudioPlayer';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NavBar } from './components/NavBar';
import { BookPage } from './pages/Audiobooks';
import { AuthPage } from './pages/Auth';
import { CollectionPage, CollectionsPage } from './pages/Collection';
import { DetailPage } from './pages/Detail';
import { HomePage } from './pages/Home';
import { LibraryPage } from './pages/Library';
import { AlbumPage, ArtistPage } from './pages/Music';
import { PersonPage } from './pages/Person';
import { PlayerPage } from './pages/Player';
import { ProfilesPage } from './pages/Profiles';
import { SearchPage } from './pages/Search';
import { SettingsPage } from './pages/Settings';
import { applyPreferences, PreferencesProvider } from './prefs';
import { LivePage, LivePlayer } from './pages/Live';
import { focusPageSoon } from './remote';
import { navigate, usePath } from './router';

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [adding, setAdding] = useState(false);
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
  else if (path.startsWith('/settings')) page = <SettingsPage user={user} tab={path.split('/')[2] ?? ''} metadataEnabled={status.metadataEnabled} onUserChanged={updated => setStatus({ ...status, user: updated })} />;
  else page = <HomePage user={user} />;

  return (
    <PreferencesProvider key={user.id} initial={status.preferences}>
      <AudioPlayerProvider key={user.id} userId={user.id}>
        {(path.startsWith('/watch/') || path.startsWith('/live/watch/') || path.startsWith('/live/recording/')) ? (
          <>
            <PauseAudio />
            <ErrorBoundary key={location}>{page}</ErrorBoundary>
          </>
        ) : (
          <>
            <a href="#main" className="skip-link">Skip to content</a>
            <NavBar user={user} onSignedOut={() => setStatus({ ...status, user: null })} onAddProfile={() => { setAdding(true); setStatus({ ...status, user: null }); }} />
            <main id="main" className="page"><ErrorBoundary key={location}>{page}</ErrorBoundary></main>
            <NowPlayingBar />
          </>
        )}
      </AudioPlayerProvider>
    </PreferencesProvider>
  );
}

/** Music or a book stops when a video starts. */
function PauseAudio() {
  const { pause } = useAudioPlayer();
  useEffect(() => pause(), [pause]);
  return null;
}
