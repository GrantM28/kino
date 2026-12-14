/**
 * Kino's main screen: a bar of tabs along the top (Home, Search, each movie
 * and TV library, Live TV, and the profile) over the chosen tab.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useBack, useNav } from '../../App';
import { absolute, api, APP_VERSION, clock, runtime, server, type Home, type Item, type Library, type LiveChannel } from '../api';
import { Focusable } from '../components/Focusable';
import { AvatarBadge, Button, Card, Fade, Field, Loading, POSTER_WIDTH, Problem, Row } from '../components/ui';
import { accentColor, colors, edge, s, type } from '../theme';

type Tab = { kind: 'home' } | { kind: 'search' } | { kind: 'library'; library: Library } | { kind: 'live' } | { kind: 'account' };

const tabKey = (tab: Tab) => (tab.kind === 'library' ? `library-${tab.library.id}` : tab.kind);

export function MainScreen({ active }: { active: boolean }) {
  const nav = useNav();
  const [tab, setTab] = useState<Tab>({ kind: 'home' });
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [live, setLive] = useState(false);

  useEffect(() => {
    api.libraries().then(all => setLibraries(all.filter(library => library.kind === 'movies' || library.kind === 'shows')), () => {});
    api.liveStatus().then(status => setLive(status.available && status.channels > 0), () => {});
  }, []);

  // Back on any tab but Home goes to Home first.
  useBack(() => {
    setTab({ kind: 'home' });
    return true;
  }, active && tab.kind !== 'home');

  const tabs: { tab: Tab; label: string }[] = [
    { tab: { kind: 'home' }, label: 'Home' },
    { tab: { kind: 'search' }, label: 'Search' },
    ...libraries.map(library => ({ tab: { kind: 'library', library } as Tab, label: library.name })),
    ...(live ? [{ tab: { kind: 'live' } as Tab, label: 'Live TV' }] : []),
  ];
  const user = nav.session.user;

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <View style={[styles.logo, { backgroundColor: accentColor() }]}><Text style={styles.logoMark}>▶</Text></View>
        {tabs.map(entry => {
          const selected = tabKey(entry.tab) === tabKey(tab);
          return (
            <Focusable key={tabKey(entry.tab)} onPress={() => setTab(entry.tab)} style={styles.tab} focusedStyle={{ backgroundColor: colors.text }} grow={false}>
              {focused => <Text style={[styles.tabText, selected && { color: colors.text }, focused && { color: colors.background }]}>{entry.label}</Text>}
            </Focusable>
          );
        })}
        <View style={{ flex: 1 }} />
        <Focusable onPress={() => setTab({ kind: 'account' })} style={styles.avatar} focusedStyle={{ borderColor: colors.text }}>
          <AvatarBadge color={user.avatar.color} emoji={user.avatar.emoji} name={user.username} size={26} />
        </Focusable>
      </View>
      <View style={{ flex: 1 }}>
        {tab.kind === 'home' ? <HomeTab active={active} /> : null}
        {tab.kind === 'search' ? <SearchTab /> : null}
        {tab.kind === 'library' ? <LibraryTab key={tab.library.id} library={tab.library} /> : null}
        {tab.kind === 'live' ? <LiveTab /> : null}
        {tab.kind === 'account' ? <AccountTab /> : null}
      </View>
    </View>
  );
}

// ---- Home ------------------------------------------------------------------------------------

function HomeTab({ active }: { active: boolean }) {
  const nav = useNav();
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState<Item | null>(null);
  const wasActive = useRef(active);

  const load = useCallback(() => {
    api.home().then(data => {
      setHome(data);
      setError(null);
      setFocused(current => current ?? data.featured?.[0] ?? data.continueWatching[0] ?? data.recentMovies[0] ?? null);
    }, problem => setError(problem.message));
  }, []);
  useEffect(load, [load]);
  // Back from a title or the player: Continue watching may have changed.
  useEffect(() => {
    if (active && !wasActive.current) load();
    wasActive.current = active;
  }, [active, load]);

  if (error && !home) return <Problem message={error} onRetry={load} />;
  if (!home) return <Loading />;

  const open = (item: Item) => nav.openItem(item);
  const rows: { title: string; items: Item[]; wide?: boolean }[] = [
    { title: 'Continue watching', items: home.continueWatching, wide: true },
    ...(home.because ? [{ title: `Because you watched ${home.because.basedOn.title}`, items: home.because.items }] : []),
    ...(home.recommended ? [{ title: 'Recommended for you', items: home.recommended.items }] : []),
    ...(home.seasonal ? [{ title: home.seasonal.title, items: home.seasonal.items }] : []),
    { title: 'My list', items: home.myList },
    { title: 'Favorites', items: home.favorites ?? [] },
    { title: 'Recently added movies', items: home.recentMovies },
    { title: 'Recently added shows', items: home.recentShows },
  ].filter(row => row.items.length);

  return (
    <View style={{ flex: 1 }}>
      {focused?.backdrop ? (
        <>
          <Image source={{ uri: absolute(focused.backdrop) }} style={styles.backdrop} resizeMode="cover" />
          <Fade from="left" style={styles.backdrop} />
          <Fade from="bottom" style={styles.backdrop} />
        </>
      ) : null}
      <Spotlight item={focused} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: s(40) }}>
        {rows.map(row => <Row key={row.title} title={row.title} items={row.items} wide={row.wide} onOpen={open} onFocusItem={setFocused} />)}
        {!rows.length ? <Text style={[type.body, { marginLeft: edge.horizontal }]}>Nothing here yet. Add a library in Kino's settings in a browser.</Text> : null}
      </ScrollView>
    </View>
  );
}

/** The focused title, large, above the rows. */
function Spotlight({ item }: { item: Item | null }) {
  if (!item) return <View style={styles.spotlight} />;
  const title = item.kind === 'episode' ? item.showTitle ?? item.title : item.title;
  const facts = [
    item.kind === 'episode' ? `S${item.season} E${item.episode} · ${item.title}` : null,
    item.year ? String(item.year) : null,
    item.contentRating,
    item.kind === 'show' ? null : runtime(item.duration),
    item.rating ? `★ ${item.rating.toFixed(1)}` : null,
  ].filter(Boolean).join('   ');
  return (
    <View style={styles.spotlight}>
      {item.logo ? <Image source={{ uri: absolute(item.logo) }} style={styles.logoArt} resizeMode="contain" /> : <Text style={type.hero} numberOfLines={1}>{title}</Text>}
      <Text style={[type.small, { color: colors.soft, marginTop: s(6) }]}>{facts}</Text>
      {item.overview ? <Text style={[type.body, { marginTop: s(6), maxWidth: s(480) }]} numberOfLines={3}>{item.overview}</Text> : null}
    </View>
  );
}

// ---- Search ------------------------------------------------------------------------------------

function SearchTab() {
  const nav = useNav();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => {
      api.search(text).then(found => { setResults(found); setError(null); }, problem => setError(problem.message));
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <View style={{ flex: 1, paddingTop: s(10) }}>
      <View style={{ paddingHorizontal: edge.horizontal }}>
        <Field label="Search movies and shows" value={query} onChangeText={setQuery} returnKeyType="search" placeholder="Title" />
      </View>
      {error ? <Text style={[type.body, { marginLeft: edge.horizontal }]}>{error}</Text> : null}
      {results && !results.length ? <Text style={[type.body, { marginLeft: edge.horizontal }]}>Nothing matches “{query.trim()}”.</Text> : null}
      {results?.length ? <Grid items={results} onOpen={item => nav.openItem(item)} /> : null}
    </View>
  );
}

// ---- A library ---------------------------------------------------------------------------------

const COLUMNS = 7;

function Grid({ items, onOpen }: { items: Item[]; onOpen: (item: Item) => void }) {
  return (
    <FlatList
      data={items}
      numColumns={COLUMNS}
      keyExtractor={item => String(item.id)}
      renderItem={({ item }) => <View style={{ marginBottom: s(12) }}><Card item={item} onPress={() => onOpen(item)} /></View>}
      contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingTop: s(8), paddingBottom: s(40) }}
      initialNumToRender={COLUMNS * 3}
      windowSize={5}
      getItemLayout={(_, index) => {
        const height = Math.round(POSTER_WIDTH * 1.5) + s(12) + s(22);
        return { length: height, offset: height * Math.floor(index / COLUMNS), index };
      }}
    />
  );
}

function LibraryTab({ library }: { library: Library }) {
  const nav = useNav();
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.libraryItems(library.id).then(all => setItems([...all].sort((a, b) => a.title.localeCompare(b.title))), problem => setError(problem.message));
  }, [library.id]);
  useEffect(load, [load]);
  if (error) return <Problem message={error} onRetry={load} />;
  if (!items) return <Loading />;
  if (!items.length) return <Problem message={`${library.name} is empty.`} />;
  return (
    <View style={{ flex: 1 }}>
      <Text style={[type.title, { marginLeft: edge.horizontal, marginVertical: s(8) }]}>{library.name}</Text>
      <Grid items={items} onOpen={item => nav.openItem(item)} />
    </View>
  );
}

// ---- Live TV -----------------------------------------------------------------------------------

function LiveTab() {
  const nav = useNav();
  const [channels, setChannels] = useState<LiveChannel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.liveChannels().then(setChannels, problem => setError(problem.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);
  if (error) return <Problem message={error} onRetry={load} />;
  if (!channels) return <Loading />;
  const now = Date.now();
  return (
    <FlatList
      data={channels}
      keyExtractor={channel => String(channel.id)}
      contentContainerStyle={{ paddingHorizontal: edge.horizontal, paddingVertical: s(10) }}
      renderItem={({ item: channel }) => {
        const program = channel.now;
        const part = program ? Math.min(1, Math.max(0, (now - program.start) / (program.end - program.start))) : 0;
        return (
          <Focusable onPress={() => nav.push({ name: 'livePlayer', channel, channels })} grow={false} style={styles.channel} focusedStyle={{ backgroundColor: colors.raised, borderColor: colors.text }}>
            <Text style={styles.channelNumber}>{channel.number}</Text>
            {channel.logo ? <Image source={{ uri: absolute(channel.logo) }} style={styles.channelLogo} resizeMode="contain" /> : <View style={styles.channelLogo} />}
            <View style={{ flex: 1 }}>
              <Text style={type.heading} numberOfLines={1}>{program?.title ?? channel.name}</Text>
              <Text style={type.small} numberOfLines={1}>
                {channel.name}
                {program ? `   ${clock((program.end - now) / 1000)} left` : ''}
                {channel.next ? `   Next: ${channel.next.title}` : ''}
              </Text>
              {program ? <View style={styles.liveTrack}><View style={[styles.liveFill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} /></View> : null}
            </View>
          </Focusable>
        );
      }}
    />
  );
}

// ---- Profile -----------------------------------------------------------------------------------

function AccountTab() {
  const nav = useNav();
  const user = nav.session.user;
  return (
    <View style={{ paddingHorizontal: edge.horizontal, paddingTop: s(24) }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: s(24) }}>
        <AvatarBadge color={user.avatar.color} emoji={user.avatar.emoji} name={user.username} size={56} />
        <View style={{ marginLeft: s(16) }}>
          <Text style={type.title}>{user.username}</Text>
          <Text style={type.small}>{server()}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row' }}>
        <Button label="Switch profile" onPress={nav.switchProfile} preferred primary />
        <Button label="Sign out" onPress={nav.signOut} />
        <Button label="Change server" onPress={nav.changeServer} />
      </View>
      <Text style={[type.small, { marginTop: s(28) }]}>Kino for TV {APP_VERSION}. Settings, subtitles and libraries are managed in Kino in a browser.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: edge.horizontal, paddingTop: edge.vertical, paddingBottom: s(8), zIndex: 2 },
  logo: { width: s(24), height: s(24), borderRadius: s(6), alignItems: 'center', justifyContent: 'center', marginRight: s(14) },
  logoMark: { color: '#000', fontSize: s(11), fontWeight: '900' },
  tab: { paddingHorizontal: s(12), paddingVertical: s(5), borderRadius: s(14), marginRight: s(4) },
  tabText: { color: colors.muted, fontSize: s(13), fontWeight: '700' },
  avatar: { borderRadius: s(16), borderWidth: s(2), borderColor: 'transparent', padding: s(1) },
  backdrop: { position: 'absolute', top: -s(60), right: 0, width: '68%', height: s(320) },
  spotlight: { height: s(150), paddingHorizontal: edge.horizontal, justifyContent: 'flex-end', paddingBottom: s(12) },
  logoArt: { width: s(260), height: s(64), alignSelf: 'flex-start' },
  channel: { flexDirection: 'row', alignItems: 'center', padding: s(10), borderRadius: s(8), marginBottom: s(6), backgroundColor: colors.surface, borderWidth: s(2), borderColor: 'transparent' },
  channelNumber: { color: colors.muted, fontSize: s(14), fontWeight: '700', width: s(44) },
  channelLogo: { width: s(60), height: s(34), marginRight: s(14) },
  liveTrack: { height: s(3), backgroundColor: colors.raised, borderRadius: s(2), marginTop: s(6) },
  liveFill: { height: '100%', borderRadius: s(2) },
});
