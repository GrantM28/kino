/**
 * Kino's main screen: a bar of tabs along the top (Home, Search, each movie
 * and TV library, Live TV, and the profile) over the chosen tab.
 */
import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, StyleSheet, Text, View } from 'react-native';
import { useBack, useNav } from '../../App';
import { absolute, api, APP_VERSION, clock, runtime, server, type Discover, type Home, type Item, type Library, type LiveChannel } from '../api';
import { Focusable } from '../components/Focusable';
import { AvatarBadge, Button, Fade, Field, ItemCard, Loading, POSTER_WIDTH, Problem, Row, RowScroller } from '../components/ui';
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

type HomeRowData = { title: string; items: Item[]; wide?: boolean };

function HomeTab({ active }: { active: boolean }) {
  const nav = useNav();
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wasActive = useRef(active);
  // The stage above the rows keeps the focused title itself, so moving focus
  // re-renders the stage and two cards, not every row.
  const toStage = useRef<(item: Item) => void>(() => {});
  const onFocusItem = useCallback((item: Item) => toStage.current(item), []);
  const connectStage = useCallback((setter: (item: Item) => void) => { toStage.current = setter; }, []);
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);

  const load = useCallback(() => {
    api.home().then(data => {
      setHome(data);
      setError(null);
    }, problem => setError(problem.message));
  }, []);
  useEffect(load, [load]);
  // Back from a title or the player: Continue watching may have changed.
  useEffect(() => {
    if (active && !wasActive.current) load();
    wasActive.current = active;
  }, [active, load]);

  const rows = useMemo<HomeRowData[]>(() => (!home ? [] : [
    { title: 'Continue watching', items: home.continueWatching, wide: true },
    ...(home.because ? [{ title: `Because you watched ${home.because.basedOn.title}`, items: home.because.items }] : []),
    ...(home.recommended ? [{ title: 'Recommended for you', items: home.recommended.items }] : []),
    ...(home.seasonal ? [{ title: home.seasonal.title, items: home.seasonal.items }] : []),
    { title: 'My list', items: home.myList },
    { title: 'Favorites', items: home.favorites ?? [] },
    { title: 'Recently added movies', items: home.recentMovies },
    { title: 'Recently added shows', items: home.recentShows },
  ].filter(row => row.items.length)), [home]);

  if (error && !home) return <Problem message={error} onRetry={load} />;
  if (!home) return <Loading />;

  return (
    <View style={{ flex: 1 }}>
      <Stage first={home.featured?.[0] ?? home.continueWatching[0] ?? home.recentMovies[0] ?? null} connect={connectStage} />
      {rows.length ? (
        <RowScroller>
          {rows.map(row => <Row key={row.title} title={row.title} items={row.items} wide={row.wide} onOpen={open} onFocusItem={onFocusItem} />)}
        </RowScroller>
      ) : <Text style={[type.body, { marginLeft: edge.horizontal }]}>Nothing here yet. Add a library in Kino's settings in a browser.</Text>}
    </View>
  );
}

/**
 * The backdrop and spotlight above Home's rows. Follows focus a beat behind,
 * so scrolling quickly along a row doesn't load every backdrop on the way.
 */
function Stage({ first, connect, short }: { first: Item | null; connect: (setter: (item: Item) => void) => void; short?: boolean }) {
  const [item, setItem] = useState<Item | null>(first);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    connect(next => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setItem(current => (current?.id === next.id ? current : next)), 180);
    });
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [connect]);
  return (
    <>
      {item?.backdrop ? (
        <>
          <Image source={{ uri: absolute(item.backdrop) }} style={styles.backdrop} resizeMode="cover" resizeMethod="resize" fadeDuration={200} />
          <Fade from="left" style={styles.backdrop} />
          <Fade from="bottom" style={styles.backdrop} />
        </>
      ) : null}
      <Spotlight item={item} short={short} />
    </>
  );
}

/** The focused title, large, above the rows. */
function Spotlight({ item, short }: { item: Item | null; short?: boolean }) {
  const height = short ? { height: s(118) } : null;
  if (!item) return <View style={[styles.spotlight, height]} />;
  const title = item.kind === 'episode' ? item.showTitle ?? item.title : item.title;
  const facts = [
    item.kind === 'episode' ? `S${item.season} E${item.episode} · ${item.title}` : null,
    item.year ? String(item.year) : null,
    item.contentRating,
    item.kind === 'show' ? null : runtime(item.duration),
    item.rating ? `★ ${item.rating.toFixed(1)}` : null,
  ].filter(Boolean).join('   ');
  return (
    <View style={[styles.spotlight, height]}>
      {/* Sized to fit its box (the short one above a library's rows too), so it never spills over what's above it. */}
      {item.logo
        ? <Image source={{ uri: absolute(item.logo) }} style={[styles.logoArt, short && { height: s(44), width: s(200) }]} resizeMode="contain" resizeMethod="resize" />
        : <Text style={[type.hero, short && { fontSize: s(26) }]} numberOfLines={1}>{title}</Text>}
      <Text style={[type.small, { color: colors.soft, marginTop: s(6) }]} numberOfLines={1}>{facts}</Text>
      {item.overview ? <Text style={[type.body, { marginTop: s(6), maxWidth: s(480) }]} numberOfLines={short ? 2 : 3}>{item.overview}</Text> : null}
    </View>
  );
}

// ---- Search ------------------------------------------------------------------------------------

function SearchTab() {
  const nav = useNav();
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);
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
      {results?.length ? <Grid items={results} onOpen={open} /> : null}
    </View>
  );
}

// ---- A library ---------------------------------------------------------------------------------

const COLUMNS = 7;
const CELL_HEIGHT = Math.round(POSTER_WIDTH * 1.5) + s(12) + s(22);
const gridKey = (item: Item) => String(item.id);

const Grid = forwardRef<FlatList<Item>, { items: Item[]; onOpen: (item: Item) => void; right?: number }>(function GridView({ items, onOpen, right = 0 }, ref) {
  const list = useRef<FlatList<Item> | null>(null);
  const indexOf = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items]);
  const currentRow = useRef(-1);
  // Keeps the focused row of posters whole: scrolls by rows, with the focused one second from the top.
  const onFocusItem = useCallback((item: Item) => {
    const row = Math.floor((indexOf.get(item.id) ?? 0) / COLUMNS);
    if (row === currentRow.current) return;
    currentRow.current = row;
    list.current?.scrollToOffset({ offset: Math.max(0, (row - 1) * CELL_HEIGHT), animated: true });
  }, [indexOf]);
  const renderItem = useCallback(({ item }: { item: Item }) => <View style={{ marginBottom: s(12) }}><ItemCard item={item} onOpen={onOpen} onFocusItem={onFocusItem} /></View>, [onOpen, onFocusItem]);
  return (
    <FlatList
      ref={node => {
        list.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      data={items}
      numColumns={COLUMNS}
      keyExtractor={gridKey}
      renderItem={renderItem}
      contentContainerStyle={{ paddingLeft: edge.horizontal, paddingRight: edge.horizontal + right, paddingTop: s(8), paddingBottom: s(40) }}
      initialNumToRender={COLUMNS * 3}
      maxToRenderPerBatch={COLUMNS * 2}
      windowSize={5}
      getItemLayout={(_, index) => ({ length: CELL_HEIGHT, offset: CELL_HEIGHT * Math.floor(index / COLUMNS), index })}
    />
  );
});

type LibraryView = 'discover' | 'all';
type Sort = 'title' | 'added' | 'year' | 'rating';
const SORTS: { id: Sort; label: string }[] = [
  { id: 'title', label: 'A–Z' },
  { id: 'added', label: 'Recently added' },
  { id: 'year', label: 'Release year' },
  { id: 'rating', label: 'Rating' },
];

/** The letter a title files under, as A–Z orders it: "The Matrix" under M, "2001" under #. */
function titleLetter(title: string): string {
  const first = title.replace(/^(the|a|an)\s+/i, '').normalize('NFD').charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}
const sortTitle = (title: string) => title.replace(/^(the|a|an)\s+/i, '');

function sortItems(items: Item[], sort: Sort): Item[] {
  const sorted = [...items];
  if (sort === 'title') sorted.sort((a, b) => sortTitle(a.title).localeCompare(sortTitle(b.title)));
  if (sort === 'added') sorted.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
  if (sort === 'year') sorted.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  if (sort === 'rating') sorted.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  return sorted;
}

const isUnwatched = (item: Item) => (item.kind === 'show' ? (item.unwatched ?? 0) > 0 : !item.progress?.watched);

/** A small toggle in a library's header: Discover, All titles, a sort, Unwatched. */
function Chip({ label, on, onPress, preferred }: { label: string; on?: boolean; onPress: () => void; preferred?: boolean }) {
  return (
    <Focusable onPress={onPress} preferred={preferred} grow={false} style={[styles.chip, on && styles.chipOn]} focusedStyle={{ backgroundColor: colors.text, borderColor: colors.text }}>
      {focused => <Text style={[styles.chipText, on && { color: colors.text }, focused && { color: colors.background }]}>{label}</Text>}
    </Focusable>
  );
}

function LibraryTab({ library }: { library: Library }) {
  const [view, setView] = useState<LibraryView>('discover');
  const [genre, setGenre] = useState<string | null>(null);
  const noun = library.kind === 'shows' ? 'shows' : 'movies';

  // Back from a genre goes back to Discover.
  useBack(() => {
    setGenre(null);
    return true;
  }, genre !== null);

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.libraryHead}>
        <Text style={type.title}>{genre ?? library.name}</Text>
        <Text style={[type.small, { marginLeft: s(10), marginRight: s(18) }]}>{genre ? library.name : `${library.itemCount.toLocaleString()} ${noun}`}</Text>
        {genre ? <Chip label="‹ Discover" onPress={() => setGenre(null)} /> : (
          <>
            <Chip label="Discover" on={view === 'discover'} onPress={() => setView('discover')} />
            <Chip label="All titles" on={view === 'all'} onPress={() => setView('all')} />
          </>
        )}
      </View>
      {genre ? <GenreGrid genre={genre} /> : view === 'discover' ? <DiscoverView library={library} onGenre={setGenre} /> : <AllTitles library={library} />}
    </View>
  );
}

function DiscoverView({ library, onGenre }: { library: Library; onGenre: (genre: string) => void }) {
  const nav = useNav();
  const [data, setData] = useState<Discover | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toStage = useRef<(item: Item) => void>(() => {});
  const onFocusItem = useCallback((item: Item) => toStage.current(item), []);
  const connectStage = useCallback((setter: (item: Item) => void) => { toStage.current = setter; }, []);
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);

  const load = useCallback(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    setError(null);
    const fetchRows = () => api.discover(library.id).then(next => {
      if (stopped) return;
      setData(next);
      // Online rankings are fetched the first time anyone looks; fill them in when they arrive.
      if (next.chartsPending && ++tries < 8) timer = setTimeout(fetchRows, 2500);
    }, problem => !stopped && setError(problem.message));
    fetchRows();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [library.id]);
  useEffect(load, [load]);

  if (error && !data) return <Problem message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.rows.length) return <Problem message={`${library.name} is empty.`} />;
  const first = data.rows.find(row => !row.wide)?.items[0] ?? data.rows[0].items[0] ?? null;
  return (
    <View style={{ flex: 1 }}>
      <Stage first={first} connect={connectStage} short />
      <RowScroller>
        {data.rows.map(row => (
          <Row
            key={row.id}
            title={row.title}
            note={row.note}
            items={row.items}
            wide={row.wide}
            onOpen={open}
            onFocusItem={onFocusItem}
            more={row.genre ? { label: 'See all', onPress: () => onGenre(row.genre!) } : undefined}
          />
        ))}
        {data.chartsPending ? <Text style={[type.small, { marginLeft: edge.horizontal }]}>Fetching what's trending…</Text> : null}
      </RowScroller>
    </View>
  );
}

function GenreGrid({ genre }: { genre: string }) {
  const nav = useNav();
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);
  const load = useCallback(() => {
    setError(null);
    api.browse(genre).then(setItems, problem => setError(problem.message));
  }, [genre]);
  useEffect(load, [load]);
  if (error) return <Problem message={error} onRetry={load} />;
  if (!items) return <Loading />;
  return <Grid items={items} onOpen={open} />;
}

const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

function AllTitles({ library }: { library: Library }) {
  const nav = useNav();
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('title');
  const [unwatchedOnly, setUnwatchedOnly] = useState(false);
  const grid = useRef<FlatList<Item>>(null);
  const open = useCallback((item: Item) => nav.openItem(item), [nav]);

  const load = useCallback(() => {
    setError(null);
    api.libraryItems(library.id).then(setItems, problem => setError(problem.message));
  }, [library.id]);
  useEffect(load, [load]);

  const shown = useMemo(() => (items ? sortItems(unwatchedOnly ? items.filter(isUnwatched) : items, sort) : []), [items, sort, unwatchedOnly]);
  const firstByLetter = useMemo(() => {
    const found = new Map<string, number>();
    if (sort === 'title') shown.forEach((item, index) => { const letter = titleLetter(item.title); if (!found.has(letter)) found.set(letter, index); });
    return found;
  }, [shown, sort]);

  if (error) return <Problem message={error} onRetry={load} />;
  if (!items) return <Loading />;
  const letters = sort === 'title' && shown.length > 40;
  const sortIndex = SORTS.findIndex(entry => entry.id === sort);

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.tools}>
        <Text style={[type.small, { marginRight: s(14) }]}>{shown.length.toLocaleString()} {shown.length === 1 ? 'title' : 'titles'}</Text>
        <Chip label={`Sort: ${SORTS[sortIndex].label}`} onPress={() => setSort(SORTS[(sortIndex + 1) % SORTS.length].id)} />
        <Chip label={unwatchedOnly ? '✓ Unwatched' : 'Unwatched'} on={unwatchedOnly} onPress={() => setUnwatchedOnly(value => !value)} />
      </View>
      {!shown.length ? <Problem message={items.length ? 'Everything here is watched.' : `${library.name} is empty.`} /> : (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ flex: 1 }}><Grid ref={grid} items={shown} onOpen={open} /></View>
          {letters ? (
            <View style={styles.letters}>
              {LETTERS.map(letter => {
                const index = firstByLetter.get(letter);
                return (
                  <Focusable
                    key={letter}
                    grow={false}
                    disabled={index === undefined}
                    focusable={index !== undefined}
                    onPress={() => index !== undefined && grid.current?.scrollToIndex({ index, animated: false })}
                    style={styles.letter}
                    focusedStyle={{ backgroundColor: colors.text }}
                  >
                    {focused => <Text style={[styles.letterText, index === undefined && { color: colors.raised }, focused && { color: colors.background }]}>{letter}</Text>}
                  </Focusable>
                );
              })}
            </View>
          ) : null}
        </View>
      )}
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
  spotlight: { height: s(150), paddingHorizontal: edge.horizontal, justifyContent: 'flex-end', paddingBottom: s(12), overflow: 'hidden' },
  logoArt: { width: s(260), height: s(64), alignSelf: 'flex-start' },
  channel: { flexDirection: 'row', alignItems: 'center', padding: s(10), borderRadius: s(8), marginBottom: s(6), backgroundColor: colors.surface, borderWidth: s(2), borderColor: 'transparent' },
  channelNumber: { color: colors.muted, fontSize: s(14), fontWeight: '700', width: s(44) },
  channelLogo: { width: s(60), height: s(34), marginRight: s(14) },
  liveTrack: { height: s(3), backgroundColor: colors.raised, borderRadius: s(2), marginTop: s(6) },
  liveFill: { height: '100%', borderRadius: s(2) },
  libraryHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: edge.horizontal, marginTop: s(4), marginBottom: s(2), zIndex: 2 },
  chip: { paddingHorizontal: s(11), paddingVertical: s(4), marginRight: s(6), borderRadius: s(12), borderWidth: s(1), borderColor: colors.raised },
  chipOn: { borderColor: colors.soft },
  chipText: { color: colors.muted, fontSize: s(11), fontWeight: '700' },
  tools: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: edge.horizontal, paddingTop: s(6) },
  letters: { width: s(22), marginRight: s(14), justifyContent: 'center' },
  letter: { height: s(14), alignItems: 'center', justifyContent: 'center', borderRadius: s(3) },
  letterText: { color: colors.muted, fontSize: s(9), fontWeight: '800' },
});
