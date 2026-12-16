/**
 * Kino for TV. Opens on the server's address the first time, then signs in
 * (or picks a profile on this device), then shows Kino: Home, Search, the
 * libraries and Live TV, with title pages and the player opening on top.
 *
 * Screens stack: Back (or Menu on an Apple TV remote) closes the top one.
 * Screens underneath stay mounted, so coming back finds them as they were,
 * with focus on what was focused.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, StatusBar, StyleSheet, TVEventControl, View } from 'react-native';
import { api, checkServer, normalizeAddress, server, setServer, setUnauthorizedHandler, type Item, type LiveChannel, type LiveRecording, type Preferences, type User } from './src/api';
import { FocusMemory } from './src/components/Focusable';
import { Splash } from './src/components/Splash';
import { Loading } from './src/components/ui';
import { ConnectScreen, OfflineScreen, SetupNeededScreen } from './src/screens/Connect';
import { LivePlayerScreen } from './src/screens/LivePlayer';
import { Screensaver } from './src/components/Screensaver';
import { MainScreen } from './src/screens/Main';
import { PersonScreen } from './src/screens/Person';
import { PlayerScreen } from './src/screens/Player';
import { ProfilesScreen, SignInScreen } from './src/screens/SignIn';
import { TitleScreen } from './src/screens/Title';
import { loadDeviceSettings } from './src/deviceSettings';
import { colors, setAccent, setReduceMotion } from './src/theme';

const SERVER_KEY = 'kino.server';

export type Route =
  | { name: 'main' }
  | { name: 'title'; id: number }
  | { name: 'person'; id: number }
  | { name: 'player'; id: number; start: number }
  | { name: 'livePlayer'; channel: LiveChannel; channels: LiveChannel[] }
  | { name: 'recordingPlayer'; recording: LiveRecording };

interface Session {
  user: User;
  preferences: Preferences;
}

interface Nav {
  push(route: Route): void;
  pop(): void;
  replace(route: Route): void;
  session: Session;
  /** Back to the profile picker or sign-in. */
  switchProfile(): void;
  signOut(): void;
  changeServer(): void;
  /** Saves preferences to the Kino account; the app shows them at once and puts them back if saving fails. */
  savePreferences(changes: Partial<Preferences>): Promise<void>;
  openItem(item: Item): void;
  /** Lets a screen handle Back first (closing a menu); returns the way to stop. */
  interceptBack(handler: () => boolean): () => void;
}

const NavContext = createContext<Nav | null>(null);

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useNav outside the app');
  return nav;
}

/**
 * Handles Back on this screen while `enabled`: return true when it did
 * something (closed a menu), false to let Back close the screen.
 */
export function useBack(handler: () => boolean, enabled = true): void {
  const nav = useNav();
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => (enabled ? nav.interceptBack(() => latest.current()) : undefined), [enabled, nav]);
}

type Phase =
  | { name: 'loading' }
  | { name: 'connect'; current: string | null }
  | { name: 'offline'; message: string }
  | { name: 'setupNeeded' }
  | { name: 'profiles' }
  | { name: 'signIn'; canGoBack: boolean }
  | { name: 'kino'; session: Session };

export default function App() {
  const [phase, setPhase] = useState<Phase>({ name: 'loading' });
  // The launch animation waits for this TV's settings, which can turn it off.
  const [splash, setSplash] = useState<boolean | null>(null);
  const splashDone = useCallback(() => setSplash(false), []);
  useEffect(() => {
    loadDeviceSettings().then(settings => setSplash(current => (current === null ? settings.launchAnimation : current)));
  }, []);

  /** Where to go once the server answers: Kino, or a profile or sign-in. */
  const arrive = useCallback(async () => {
    try {
      const status = await api.status();
      if (status.needsSetup) return setPhase({ name: 'setupNeeded' });
      if (status.user) {
        applyPreferences(status.preferences);
        return setPhase({ name: 'kino', session: { user: status.user, preferences: status.preferences } });
      }
      const profiles = await api.profiles().catch(() => []);
      setPhase(profiles.length ? { name: 'profiles' } : { name: 'signIn', canGoBack: false });
    } catch (error) {
      setPhase({ name: 'offline', message: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(SERVER_KEY).then(saved => {
      const address = saved ? normalizeAddress(saved) : null;
      if (!address) return setPhase({ name: 'connect', current: null });
      setServer(address);
      arrive();
    });
  }, [arrive]);

  useEffect(() => {
    setUnauthorizedHandler(() => setPhase(current => (current.name === 'kino' ? { name: 'profiles' } : current)));
  }, []);

  const connected = useCallback(async (address: string) => {
    await AsyncStorage.setItem(SERVER_KEY, address);
    setServer(address);
    arrive();
  }, [arrive]);

  let body: React.ReactNode;
  switch (phase.name) {
    case 'loading':
      body = splash !== false ? null : <Loading />;
      break;
    case 'connect':
      body = <ConnectScreen current={phase.current} check={checkServer} onConnected={connected} />;
      break;
    case 'offline':
      body = <OfflineScreen address={server()} message={phase.message} onRetry={() => { setPhase({ name: 'loading' }); arrive(); }} onChange={() => setPhase({ name: 'connect', current: server() })} />;
      break;
    case 'setupNeeded':
      body = <SetupNeededScreen address={server()} onRetry={() => { setPhase({ name: 'loading' }); arrive(); }} onChange={() => setPhase({ name: 'connect', current: server() })} />;
      break;
    case 'profiles':
      body = <ProfilesScreen onChosen={arrive} onAdd={() => setPhase({ name: 'signIn', canGoBack: true })} onChangeServer={() => setPhase({ name: 'connect', current: server() })} />;
      break;
    case 'signIn':
      body = <SignInScreen onSignedIn={arrive} onBack={phase.canGoBack ? () => setPhase({ name: 'profiles' }) : undefined} onChangeServer={() => setPhase({ name: 'connect', current: server() })} />;
      break;
    case 'kino':
      body = (
        <Kino
          session={phase.session}
          onSwitchProfile={() => setPhase({ name: 'profiles' })}
          onSignOut={async () => {
            await api.logout().catch(() => {});
            arrive();
          }}
          onChangeServer={() => setPhase({ name: 'connect', current: server() })}
          onPreferences={preferences => {
            applyPreferences(preferences);
            setPhase(current => (current.name === 'kino' ? { name: 'kino', session: { ...current.session, preferences } } : current));
          }}
        />
      );
      break;
  }
  return (
    <View style={styles.app}>
      <StatusBar hidden />
      {body}
      {splash ? <Splash ready={phase.name !== 'loading'} onDone={splashDone} /> : null}
    </View>
  );
}

/** Preferences that change how the whole app looks, not just one screen. */
function applyPreferences(preferences: Preferences): void {
  setAccent(preferences.accent);
  setReduceMotion(preferences.reduceMotion);
}

function Kino({ session, onSwitchProfile, onSignOut, onChangeServer, onPreferences }: {
  session: Session;
  onSwitchProfile: () => void;
  onSignOut: () => void;
  onChangeServer: () => void;
  onPreferences: (preferences: Preferences) => void;
}) {
  const latestPreferences = useRef(session.preferences);
  latestPreferences.current = session.preferences;
  const savePreferences = useCallback(async (changes: Partial<Preferences>) => {
    const before = latestPreferences.current;
    onPreferences({ ...before, ...changes });
    try {
      onPreferences(await api.savePreferences(changes));
    } catch (error) {
      onPreferences(before);
      throw error;
    }
  }, [onPreferences]);

  const [stack, setStack] = useState<{ key: number; route: Route }[]>([{ key: 0, route: { name: 'main' } }]);
  const nextKey = useRef(1);
  const memories = useRef(new Map<number, { current: View | null }>());
  const interceptors = useRef<(() => boolean)[]>([]);
  const [intercepting, setIntercepting] = useState(0);
  const depth = useRef(1);
  depth.current = stack.length;

  const nav = useMemo<Nav>(() => ({
    push: route => setStack(current => [...current, { key: nextKey.current++, route }]),
    pop: () => setStack(current => (current.length > 1 ? current.slice(0, -1) : current)),
    replace: route => setStack(current => [...current.slice(0, -1), { key: nextKey.current++, route }]),
    session,
    switchProfile: onSwitchProfile,
    signOut: onSignOut,
    changeServer: onChangeServer,
    savePreferences,
    openItem: item => setStack(current => [...current, { key: nextKey.current++, route: { name: 'title', id: item.kind === 'episode' && item.showId ? item.showId : item.id } }]),
    interceptBack: handler => {
      interceptors.current.push(handler);
      setIntercepting(count => count + 1);
      return () => {
        interceptors.current = interceptors.current.filter(entry => entry !== handler);
        setIntercepting(count => count - 1);
      };
    },
  }), [session, onSwitchProfile, onSignOut, onChangeServer, savePreferences]);

  // One Back handler for the app: the newest screen handler first, then closing the top screen.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      for (const handler of [...interceptors.current].reverse()) if (handler()) return true;
      if (depth.current > 1) {
        setStack(current => current.slice(0, -1));
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, []);

  // On an Apple TV remote, Menu goes back while there's somewhere to go back to, and to the TV's home screen otherwise.
  useEffect(() => {
    if (stack.length > 1 || intercepting > 0) TVEventControl?.enableTVMenuKey?.();
    else TVEventControl?.disableTVMenuKey?.();
  }, [stack.length, intercepting]);

  // Focus goes back to what was focused on a screen when it's on top again.
  const top = stack[stack.length - 1].key;
  useEffect(() => {
    const memory = memories.current.get(top);
    const timer = setTimeout(() => {
      const node = memory?.current as (View & { requestTVFocus?: () => void }) | null | undefined;
      node?.requestTVFocus?.();
    }, 60);
    for (const key of memories.current.keys()) if (!stack.some(entry => entry.key === key)) memories.current.delete(key);
    return () => clearTimeout(timer);
  }, [top, stack]);

  return (
    <NavContext.Provider value={nav}>
      {stack.map((entry, index) => {
        if (!memories.current.has(entry.key)) memories.current.set(entry.key, { current: null });
        const visible = index === stack.length - 1;
        return (
          <FocusMemory.Provider key={entry.key} value={memories.current.get(entry.key)!}>
            <View style={[StyleSheet.absoluteFill, !visible && styles.hidden]} pointerEvents={visible ? 'auto' : 'none'}>
              <RouteView route={entry.route} active={visible} />
            </View>
          </FocusMemory.Provider>
        );
      })}
      <Screensaver allowed={!PLAYING.has(stack[stack.length - 1].route.name)} />
    </NavContext.Provider>
  );
}

/** Screens that play something, where the screensaver never comes on. */
const PLAYING = new Set<Route['name']>(['player', 'livePlayer']);

function RouteView({ route, active }: { route: Route; active: boolean }) {
  switch (route.name) {
    case 'main':
      return <MainScreen active={active} />;
    case 'title':
      return <TitleScreen id={route.id} active={active} />;
    case 'person':
      return <PersonScreen id={route.id} />;
    case 'player':
      return <PlayerScreen id={route.id} start={route.start} />;
    case 'livePlayer':
      return <LivePlayerScreen channel={route.channel} channels={route.channels} />;
    case 'recordingPlayer':
      return <LivePlayerScreen recording={route.recording} />;
  }
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: colors.background },
  hidden: { display: 'none' },
});
