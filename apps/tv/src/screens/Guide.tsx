/**
 * Live TV: a channel guide laid out like a TV's own. Channels run down the
 * left, time runs across, and what's under the cursor is described at the top.
 *
 * The grid is one focusable thing that moves its own cursor: the remote's
 * arrows step between showings (Left and Right) and channels (Up and Down),
 * keeping to the same time as you go up and down. Focus stays in the grid
 * except Up from the first channel, which goes back to the tabs.
 *
 * OK on what's on now watches the channel; OK on something later, or holding
 * OK on anything, offers recording, starring the channel, and showing only
 * starred channels. Number buttons jump to a channel, and Back brings the
 * guide back to now.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, TVFocusGuideView, useTVEventHandler, View, type LayoutChangeEvent } from 'react-native';
import { useBack, useNav } from '../../App';
import { absolute, api, type LiveChannel, type LiveGuide, type LiveProgram } from '../api';
import { Focusable } from '../components/Focusable';
import { ChoiceList, Loading, Problem, Sheet, type Choice } from '../components/ui';
import { useRemoteKeys } from '../remoteKeys';
import { accentColor, colors, edge, s, type } from '../theme';

const MINUTE = 60_000;
const SLOT = 30 * MINUTE;
/** How much of the guide shows across the screen. */
const SPAN = 2 * 60 * MINUTE;
/** How far ahead the guide is loaded. */
const HOURS = 24;
const ROW = s(46);
const CHANNEL_WIDTH = s(150);
const HEADER = s(22);

/** A showing in the grid, or a stretch with nothing in the guide. */
type Cell = LiveProgram & { gap?: boolean };

/** Remembers on this TV whether the guide shows only favorite channels. */
const FAVORITES_KEY = 'kino.guideFavorites';

const floorSlot = (time: number) => Math.floor(time / SLOT) * SLOT;

function clock(time: number): string {
  const date = new Date(time);
  const hours = date.getHours();
  return `${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function clockWithHalf(time: number): string {
  return `${clock(time)} ${new Date(time).getHours() < 12 ? 'AM' : 'PM'}`;
}

function day(time: number): string {
  const date = new Date(time);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getDay()];
}

function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

/** Each channel's showings in order, with the gaps filled so the cursor always has somewhere to go. */
function cellsFor(guide: LiveGuide): Map<number, Cell[]> {
  const byChannel = new Map<number, LiveProgram[]>();
  for (const program of guide.programs) {
    const list = byChannel.get(program.channelId) ?? [];
    list.push(program);
    byChannel.set(program.channelId, list);
  }
  const result = new Map<number, Cell[]>();
  for (const channel of guide.channels) {
    const programs = (byChannel.get(channel.id) ?? []).sort((a, b) => a.start - b.start);
    const cells: Cell[] = [];
    let at = guide.from;
    const gap = (start: number, end: number) => cells.push({ channelId: channel.id, start, end, title: 'No guide information', subtitle: null, description: null, gap: true });
    for (const program of programs) {
      if (program.end <= at) continue;
      if (program.start > at) gap(at, program.start);
      cells.push(program);
      at = program.end;
    }
    if (at < guide.to) gap(at, guide.to);
    result.set(channel.id, cells);
  }
  return result;
}

export function LiveTab({ active }: { active: boolean }) {
  const nav = useNav();
  const [guide, setGuide] = useState<LiveGuide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [row, setRow] = useState(0);
  const [firstRow, setFirstRow] = useState(0);
  /** The time the cursor sits at: the focused showing is the one on air then, on the focused channel. */
  const [at, setAt] = useState(Date.now());
  const [windowStart, setWindowStart] = useState(floorSlot(Date.now()));
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [focused, setFocused] = useState(false);
  const [options, setOptions] = useState<{ channel: LiveChannel; cell: Cell } | null>(null);
  const [notice, setNotice] = useState('');
  const [typed, setTyped] = useState('');
  const typedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(FAVORITES_KEY).then(value => setFavoritesOnly(value === '1'), () => {});
  }, []);

  const load = useCallback(() => {
    const time = Date.now();
    api.liveGuide(floorSlot(time), HOURS).then(next => {
      setGuide(next);
      setError(null);
      setNow(time);
      // Once a half hour has gone by, the guide starts later; keep the cursor on screen.
      setWindowStart(start => Math.max(start, floorSlot(time)));
      setAt(value => Math.max(value, time));
    }, problem => setError(problem.message));
  }, []);

  // The listings reload every five minutes (and on coming back from watching); the now line moves every half minute.
  useEffect(() => {
    if (!active) return undefined;
    load();
    const reload = setInterval(load, 5 * MINUTE);
    const tick = setInterval(() => {
      const time = Date.now();
      setNow(time);
      setWindowStart(start => Math.max(start, floorSlot(time)));
      setAt(value => Math.max(value, time));
    }, 30_000);
    return () => {
      clearInterval(reload);
      clearInterval(tick);
    };
  }, [active, load]);
  useEffect(() => () => { if (typedTimer.current) clearTimeout(typedTimer.current); }, []);

  const cells = useMemo(() => (guide ? cellsFor(guide) : new Map<number, Cell[]>()), [guide]);
  const hasFavorites = useMemo(() => !!guide?.channels.some(entry => entry.favorite), [guide]);
  const channels = useMemo(() => {
    const all = guide?.channels ?? [];
    return favoritesOnly && hasFavorites ? all.filter(entry => entry.favorite) : all;
  }, [guide, favoritesOnly, hasFavorites]);
  const base = floorSlot(now);
  const lastWindow = guide ? Math.max(base, floorSlot(guide.to - SPAN)) : base;
  const visibleRows = Math.max(1, Math.floor((size.height - HEADER) / ROW));
  const perMs = size.width > 0 ? (size.width - CHANNEL_WIDTH) / SPAN : 0;

  const channel = channels[Math.min(row, channels.length - 1)];
  const rowCells = channel ? cells.get(channel.id) ?? [] : [];
  const index = Math.max(0, rowCells.findIndex(cell => cell.start <= at && at < cell.end));
  const cell = rowCells[index];

  const goToRow = (next: number) => {
    const clamped = Math.max(0, Math.min(channels.length - 1, next));
    setRow(clamped);
    setFirstRow(first => (clamped < first ? clamped : clamped >= first + visibleRows ? clamped - visibleRows + 1 : first));
  };

  const step = (by: 1 | -1) => {
    const target = rowCells[index + by];
    if (!target) return;
    if (by === 1) {
      // A showing starting in the last half hour on screen, or past it, moves the guide on.
      let start = windowStart;
      if (target.start >= windowStart + SPAN - SLOT) start = Math.min(lastWindow, floorSlot(target.start) - SLOT);
      setWindowStart(start);
      setAt(Math.max(target.start, start));
    } else if (target.end > windowStart) {
      setAt(Math.max(target.start, windowStart, now));
    } else {
      const start = Math.max(base, floorSlot(target.start));
      setWindowStart(start);
      setAt(Math.max(target.start, start, now));
    }
  };

  const jump = (by: number) => {
    const start = Math.max(base, Math.min(lastWindow, windowStart + by));
    setWindowStart(start);
    setAt(start === base ? Math.max(now, start) : start);
  };

  const backToNow = () => {
    setWindowStart(base);
    setAt(Date.now());
  };

  useTVEventHandler(event => {
    if (!focused || options || !active || !guide) return;
    const kind = event?.eventType;
    if (kind === 'right') step(1);
    else if (kind === 'left') step(-1);
    else if (kind === 'down') goToRow(row + 1);
    else if (kind === 'up') goToRow(row - 1);
    else if (kind === 'fastForward') jump(SPAN);
    else if (kind === 'rewind') jump(-SPAN);
  });

  useBack(() => {
    backToNow();
    return true;
  }, active && !options && (windowStart !== base || at > now + MINUTE));

  useBack(() => {
    setOptions(null);
    return true;
  }, options !== null);

  // Typing a channel number jumps to it once the typing stops.
  useRemoteKeys(key => {
    if (key === 'delete') return setTyped(value => value.slice(0, -1));
    setTyped(value => {
      const entry = (value + key).slice(0, 8);
      if (typedTimer.current) clearTimeout(typedTimer.current);
      typedTimer.current = setTimeout(() => {
        const found = channels.findIndex(other => other.number === entry);
        const loose = found >= 0 ? found : channels.findIndex(other => other.number.startsWith(entry));
        if (loose >= 0) {
          setRow(loose);
          setFirstRow(Math.max(0, Math.min(loose, channels.length - visibleRows)));
        }
        setTyped('');
      }, 1200);
      return entry;
    });
  }, active && focused && !options);

  const watch = (target: LiveChannel) => nav.push({ name: 'livePlayer', channel: target, channels });

  const press = () => {
    if (!channel || !cell) return;
    if (cell.start <= Date.now() || cell.gap) watch(channel);
    else setOptions({ channel, cell });
  };

  const record = (series: boolean) => {
    if (!options) return;
    const { channel: target, cell: showing } = options;
    setOptions(null);
    api.record(target.id, showing.start, series).then(() => {
      setNotice(series ? `Recording every episode of ${showing.title}.` : `Recording ${showing.title}.`);
      load();
    }, problem => setNotice(`Couldn't record that: ${problem.message}`));
  };

  const toggleFavorite = () => {
    if (!options) return;
    const target = options.channel;
    const favorite = !target.favorite;
    setOptions(null);
    setGuide(current => current && { ...current, channels: current.channels.map(entry => (entry.id === target.id ? { ...entry, favorite } : entry)) });
    api.setChannelFavorite(target.id, favorite).then(
      () => setNotice(favorite ? `${target.name} is in your favorites.` : `${target.name} is out of your favorites.`),
      problem => { setNotice(`Couldn't change that: ${problem.message}`); load(); },
    );
  };

  const showFavorites = (on: boolean) => {
    setOptions(null);
    setFavoritesOnly(on);
    setRow(0);
    setFirstRow(0);
    AsyncStorage.setItem(FAVORITES_KEY, on ? '1' : '0').catch(() => {});
  };

  const cancel = () => {
    if (!options?.cell.recordingId) return;
    const showing = options.cell;
    setOptions(null);
    api.cancelRecording(showing.recordingId!).then(() => {
      setNotice(`${showing.title} won't be recorded.`);
      load();
    }, problem => setNotice(`Couldn't cancel that: ${problem.message}`));
  };

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (error && !guide) return <Problem message={error} onRetry={load} />;
  if (!guide) return <Loading />;
  if (!channels.length) return <Problem message="There are no channels to show yet." onRetry={load} />;

  const windowEnd = windowStart + SPAN;
  const choices: Choice[] = options ? [
    ...(options.cell.start <= Date.now() || options.cell.gap ? [{ key: 'watch', label: `Watch ${options.channel.name}`, icon: 'play' as const }] : []),
    ...(options.cell.gap ? [] : options.cell.recordingId
      ? [{ key: 'cancel', label: "Don't record", icon: 'close' as const }]
      : [{ key: 'once', label: 'Record this showing' }, { key: 'series', label: 'Record every episode', note: 'Every showing on this channel' }]),
    ...(options.cell.start > Date.now() ? [{ key: 'watch', label: `Watch ${options.channel.name} now`, icon: 'play' as const }] : []),
    options.channel.favorite
      ? { key: 'unfavorite', label: `Remove ${options.channel.name} from favorites`, icon: 'heartFilled' as const }
      : { key: 'favorite', label: `Add ${options.channel.name} to favorites`, icon: 'heart' as const },
    ...(favoritesOnly && hasFavorites
      ? [{ key: 'all', label: 'Show all channels' }]
      : hasFavorites || !options.channel.favorite ? [{ key: 'favoritesOnly', label: 'Show only favorite channels', note: hasFavorites ? undefined : 'Add one first' }] : []),
  ] : [];

  return (
    <View style={styles.tab}>
      <Details channel={channel} cell={cell} now={now} notice={notice} />

      <TVFocusGuideView style={{ flex: 1 }} trapFocusDown trapFocusLeft trapFocusRight trapFocusUp={row > 0}>
        <Focusable
          preferred
          grow={false}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPress={press}
          onLongPress={() => channel && cell && setOptions({ channel, cell })}
          style={{ flex: 1 }}
          onLayout={(event: LayoutChangeEvent) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
        >
          {perMs > 0 ? (
            <View style={{ flex: 1 }}>
              <View style={styles.timeRow}>
                <Text style={[styles.dayText, { width: CHANNEL_WIDTH }]}>{day(windowStart)}</Text>
                {[0, 1, 2, 3].map(slot => {
                  const time = windowStart + slot * SLOT;
                  return <Text key={time} style={[styles.timeText, { left: CHANNEL_WIDTH + slot * SLOT * perMs }]}>{slot === 0 || new Date(time).getHours() === 0 && new Date(time).getMinutes() === 0 ? clockWithHalf(time) : clock(time)}</Text>;
                })}
              </View>
              {channels.slice(firstRow, firstRow + visibleRows).map((entry, offset) => (
                <GuideRow
                  key={entry.id}
                  channel={entry}
                  cells={cells.get(entry.id) ?? []}
                  selected={firstRow + offset === row}
                  focusedCell={firstRow + offset === row && focused ? cell : undefined}
                  windowStart={windowStart}
                  windowEnd={windowEnd}
                  perMs={perMs}
                  now={now}
                />
              ))}
              {now >= windowStart && now < windowEnd ? (
                <View pointerEvents="none" style={[styles.nowLine, { left: CHANNEL_WIDTH + (now - windowStart) * perMs, backgroundColor: accentColor() }]} />
              ) : null}
              {firstRow + visibleRows < channels.length ? <View pointerEvents="none" style={styles.fade} /> : null}
            </View>
          ) : <View />}
        </Focusable>
      </TVFocusGuideView>

      {typed ? <View style={styles.typed} pointerEvents="none"><Text style={styles.typedText}>{typed}</Text></View> : null}

      {options ? (
        <Sheet title={options.cell.title}>
          <Text style={[type.small, { marginTop: -s(6), marginBottom: s(12) }]}>
            {options.channel.number} {options.channel.name} · {day(options.cell.start)} {clockWithHalf(options.cell.start)}
          </Text>
          <ChoiceList
            options={choices}
            onChoose={key => {
              if (key === 'watch') {
                setOptions(null);
                watch(options.channel);
              } else if (key === 'cancel') cancel();
              else if (key === 'favorite' || key === 'unfavorite') toggleFavorite();
              else if (key === 'favoritesOnly') { if (hasFavorites) showFavorites(true); }
              else if (key === 'all') showFavorites(false);
              else record(key === 'series');
            }}
          />
        </Sheet>
      ) : null}
    </View>
  );
}

/** What's under the cursor, above the grid. */
function Details({ channel, cell, now, notice }: { channel?: LiveChannel; cell?: Cell; now: number; notice: string }) {
  if (!channel || !cell) return <View style={styles.details} />;
  const live = cell.start <= now && now < cell.end;
  const part = live ? Math.min(1, (now - cell.start) / (cell.end - cell.start)) : 0;
  const numbering = cell.season != null && cell.episode != null ? `S${cell.season} E${cell.episode}` : cell.episode != null ? `Episode ${cell.episode}` : null;
  const meta = [
    cell.gap ? null : `${day(cell.start) === 'Today' ? '' : `${day(cell.start)} `}${clock(cell.start)} – ${clockWithHalf(cell.end)}`,
    numbering,
    cell.category,
  ].filter(Boolean).join('   ·   ');
  return (
    <View style={styles.details}>
      <View style={{ flex: 1, paddingRight: s(24) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={[type.title, { flexShrink: 1 }]} numberOfLines={1}>{cell.gap ? channel.name : cell.title}</Text>
          {cell.isNew ? <Text style={[styles.badge, { borderColor: accentColor(), color: accentColor() }]}>NEW</Text> : null}
          {cell.recordingId ? <Text style={[styles.badge, { borderColor: colors.danger, color: colors.danger }]}>● REC</Text> : null}
        </View>
        {meta ? <Text style={[styles.meta, { marginTop: s(3) }]} numberOfLines={1}>{meta}</Text> : null}
        {cell.subtitle ? <Text style={[type.body, { color: colors.soft, marginTop: s(4) }]} numberOfLines={1}>{cell.subtitle}</Text> : null}
        <Text style={[type.small, { marginTop: s(4) }]} numberOfLines={2}>
          {notice || (cell.gap ? "This channel hasn't listed what's on." : cell.description ?? '')}
        </Text>
      </View>
      <View style={styles.status}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={styles.statusNumber}>{channel.number}</Text>
          {channel.logo ? <Image source={{ uri: absolute(channel.logo) }} style={styles.statusLogo} resizeMode="contain" /> : <Text style={[type.heading, { maxWidth: s(150) }]} numberOfLines={1}>{channel.name}</Text>}
        </View>
        {live ? (
          <>
            <Text style={[styles.statusText, { color: accentColor() }]}>ON NOW · {duration(cell.end - now)} left</Text>
            <View style={styles.statusTrack}><View style={[styles.statusFill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} /></View>
          </>
        ) : cell.gap ? null : (
          <Text style={styles.statusText}>STARTS IN {duration(cell.start - now).toUpperCase()}</Text>
        )}
        <Text style={styles.hint}>{live || cell.gap ? 'OK to watch · hold OK for more' : 'OK to record · hold OK for more'}</Text>
      </View>
    </View>
  );
}

const GuideRow = React.memo(function GuideRowView({ channel, cells, selected, focusedCell, windowStart, windowEnd, perMs, now }: {
  channel: LiveChannel;
  cells: Cell[];
  selected: boolean;
  focusedCell?: Cell;
  windowStart: number;
  windowEnd: number;
  perMs: number;
  now: number;
}) {
  return (
    <View style={styles.row}>
      <View style={[styles.channel, selected && { borderLeftColor: accentColor(), backgroundColor: colors.surface }]}>
        <Text style={[styles.channelNumber, selected && { color: colors.text }]} numberOfLines={1}>{channel.number}{channel.favorite ? <Text style={{ color: accentColor() }}> ♥</Text> : null}</Text>
        {channel.logo
          ? <Image source={{ uri: absolute(channel.logo) }} style={styles.channelLogo} resizeMode="contain" />
          : <Text style={[styles.channelName, selected && { color: colors.text }]} numberOfLines={2}>{channel.name}</Text>}
      </View>
      <View style={styles.cells}>
        {cells.filter(cell => cell.end > windowStart && cell.start < windowEnd).map(cell => {
          const start = Math.max(cell.start, windowStart);
          const end = Math.min(cell.end, windowEnd);
          const width = (end - start) * perMs - s(2);
          const isFocused = focusedCell === cell;
          const live = cell.start <= now && now < cell.end;
          return (
            <View
              key={cell.start}
              style={[
                styles.cell,
                { left: (start - windowStart) * perMs, width },
                live && !cell.gap && styles.cellLive,
                cell.gap && styles.cellGap,
                isFocused && { backgroundColor: colors.text },
              ]}
            >
              {width > s(26) ? (
                <>
                  <Text style={[styles.cellTitle, cell.gap && { color: colors.muted, fontWeight: '600' }, isFocused && { color: colors.background }]} numberOfLines={1}>
                    {cell.start < windowStart ? '‹ ' : ''}{cell.recordingId ? <Text style={{ color: colors.danger }}>● </Text> : null}{cell.title}
                  </Text>
                  {width > s(90) && !cell.gap ? (
                    <Text style={[styles.cellTime, isFocused && { color: colors.raised }]} numberOfLines={1}>
                      {cell.subtitle ?? `${clock(cell.start)} – ${clock(cell.end)}`}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  tab: { flex: 1, paddingHorizontal: edge.horizontal, paddingTop: s(6), paddingBottom: s(12) },
  details: { height: s(112), flexDirection: 'row', marginBottom: s(10) },
  meta: { color: colors.soft, fontSize: s(12), fontWeight: '600' },
  badge: { marginLeft: s(10), paddingHorizontal: s(5), paddingVertical: s(1), borderWidth: s(1.5), fontSize: s(9), fontWeight: '800', letterSpacing: s(0.8) },
  status: { width: s(230), alignItems: 'flex-end' },
  statusNumber: { color: colors.muted, fontSize: s(15), fontWeight: '800', marginRight: s(10) },
  statusLogo: { width: s(80), height: s(34) },
  statusText: { color: colors.soft, fontSize: s(10), fontWeight: '800', letterSpacing: s(1), marginTop: s(10) },
  statusTrack: { width: s(180), height: s(3), backgroundColor: colors.raised, marginTop: s(6) },
  statusFill: { height: '100%' },
  hint: { color: colors.muted, fontSize: s(10), marginTop: 'auto' },
  timeRow: { height: HEADER, flexDirection: 'row', alignItems: 'center', borderBottomWidth: s(1.5), borderBottomColor: colors.text },
  dayText: { color: colors.text, fontSize: s(11), fontWeight: '800', paddingLeft: s(10) },
  timeText: { position: 'absolute', color: colors.soft, fontSize: s(11), fontWeight: '700', paddingLeft: s(6) },
  row: { height: ROW, flexDirection: 'row', borderBottomWidth: s(1), borderBottomColor: colors.background },
  channel: { width: CHANNEL_WIDTH, flexDirection: 'row', alignItems: 'center', paddingHorizontal: s(8), borderLeftWidth: s(3), borderLeftColor: 'transparent' },
  channelNumber: { width: s(44), color: colors.muted, fontSize: s(12), fontWeight: '800' },
  channelLogo: { flex: 1, height: s(28) },
  channelName: { flex: 1, color: colors.soft, fontSize: s(11), fontWeight: '700' },
  cells: { flex: 1 },
  cell: { position: 'absolute', top: s(2), bottom: s(2), justifyContent: 'center', paddingHorizontal: s(8), backgroundColor: colors.surface, overflow: 'hidden' },
  cellLive: { backgroundColor: colors.raised },
  cellGap: { backgroundColor: 'transparent', borderWidth: s(1), borderColor: colors.surface },
  cellTitle: { color: colors.text, fontSize: s(12), fontWeight: '700' },
  cellTime: { color: colors.muted, fontSize: s(10), marginTop: s(1) },
  nowLine: { position: 'absolute', top: 0, bottom: 0, width: s(2) },
  fade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: s(18), backgroundColor: 'rgba(11,11,12,0.6)' },
  typed: { position: 'absolute', top: s(8), right: edge.horizontal, backgroundColor: 'rgba(0,0,0,0.85)', paddingHorizontal: s(16), paddingVertical: s(8) },
  typedText: { color: colors.text, fontSize: s(30), fontWeight: '800', fontVariant: ['tabular-nums'] },
});
