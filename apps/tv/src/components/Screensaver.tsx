/**
 * After a while with no button pressed (and nothing playing), artwork from the
 * library drifts slowly across the screen with the time in the corner, so a
 * TV left on Kino doesn't sit on one still picture. Any button brings Kino
 * back. How long it waits, or whether it comes on at all, is a setting on
 * this TV.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, Text, useTVEventHandler, View } from 'react-native';
import { useBack } from '../../App';
import { absolute, api, type Item } from '../api';
import { loadDeviceSettings } from '../deviceSettings';
import { useRemoteKeys } from '../remoteKeys';
import { colors, edge, s, type } from '../theme';
import { Focusable } from './Focusable';

/** How long each picture shows. */
const SLIDE_MS = 12_000;
const FADE_MS = 1500;

function clock(): string {
  const date = new Date();
  return `${date.getHours() % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Shows the screensaver over Kino once it has been idle long enough, while `allowed`. */
export function Screensaver({ allowed }: { allowed: boolean }) {
  const [minutes, setMinutes] = useState(0);
  const [showing, setShowing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The setting is read again each time it could matter, so a change in Settings applies straight away.
  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!allowed || !minutes) return;
    timer.current = setTimeout(() => setShowing(true), minutes * 60_000);
  }, [allowed, minutes]);

  useEffect(() => {
    loadDeviceSettings().then(settings => setMinutes(settings.screensaverMinutes), () => {});
  }, [showing]);
  useEffect(() => {
    arm();
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [arm]);
  useEffect(() => {
    if (!allowed) setShowing(false);
  }, [allowed]);

  const wake = useCallback(() => {
    loadDeviceSettings().then(settings => setMinutes(settings.screensaverMinutes), () => {});
    setShowing(false);
    arm();
  }, [arm]);

  useTVEventHandler(event => {
    // Focus moving reports as events too; only real presses count.
    if (!event?.eventType || event.eventType === 'focus' || event.eventType === 'blur') return;
    wake();
  });
  useRemoteKeys(() => wake(), true);
  useBack(() => {
    wake();
    return true;
  }, showing);

  return showing ? <Slides onWake={wake} /> : null;
}

function Slides({ onWake }: { onWake: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [index, setIndex] = useState(0);
  const [time, setTime] = useState(clock());
  const fade = useRef(new Animated.Value(0)).current;
  const drift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    api.home().then(home => {
      const pool = [...(home.featured ?? []), ...home.recentMovies, ...home.recentShows, ...(home.myList ?? [])];
      const seen = new Set<number>();
      const withArt = pool.filter(item => item.backdrop && !seen.has(item.id) && seen.add(item.id));
      // A different order each time.
      for (let at = withArt.length - 1; at > 0; at--) {
        const other = Math.floor(Math.random() * (at + 1));
        [withArt[at], withArt[other]] = [withArt[other]!, withArt[at]!];
      }
      setItems(withArt.slice(0, 30));
    }, () => {});
    const tick = setInterval(() => setTime(clock()), 15_000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (!items.length) return undefined;
    fade.setValue(0);
    drift.setValue(0);
    const animation = Animated.parallel([
      Animated.sequence([
        Animated.timing(fade, { toValue: 1, duration: FADE_MS, useNativeDriver: true }),
        Animated.delay(SLIDE_MS - FADE_MS * 2),
        Animated.timing(fade, { toValue: 0, duration: FADE_MS, useNativeDriver: true }),
      ]),
      Animated.timing(drift, { toValue: 1, duration: SLIDE_MS, easing: Easing.linear, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => finished && setIndex(value => (value + 1) % items.length));
    return () => animation.stop();
  }, [index, items, fade, drift]);

  const item = items[index];
  // Alternate slides drift left and right.
  const direction = index % 2 ? 1 : -1;
  return (
    <View style={styles.screen}>
      {item ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
          <Animated.Image
            source={{ uri: absolute(item.backdrop) }}
            resizeMode="cover"
            style={[styles.art, {
              transform: [
                { scale: drift.interpolate({ inputRange: [0, 1], outputRange: [1.08, 1.16] }) },
                { translateX: drift.interpolate({ inputRange: [0, 1], outputRange: [0, direction * s(30)] }) },
              ],
            }]}
          />
          <View style={styles.shade} />
          <View style={styles.caption}>
            {item.logo ? <Image source={{ uri: absolute(item.logo) }} style={styles.logo} resizeMode="contain" /> : <Text style={type.title} numberOfLines={1}>{item.title}</Text>}
            {item.year ? <Text style={[type.small, { marginTop: s(4) }]}>{item.year}</Text> : null}
          </View>
        </Animated.View>
      ) : null}
      <Text style={styles.clock}>{time}</Text>
      {/* Holds focus while it shows, so the press that wakes Kino doesn't also act on the screen underneath. */}
      <Focusable preferred grow={false} onPress={onWake} style={StyleSheet.absoluteFill}>
        <View />
      </Focusable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  art: { ...StyleSheet.absoluteFillObject },
  shade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '40%', backgroundColor: 'rgba(0,0,0,0.45)' },
  caption: { position: 'absolute', left: edge.horizontal, bottom: edge.vertical + s(6), maxWidth: '50%' },
  logo: { width: s(220), height: s(70) },
  clock: { position: 'absolute', right: edge.horizontal, bottom: edge.vertical, color: colors.text, fontSize: s(28), fontWeight: '300', fontVariant: ['tabular-nums'], opacity: 0.85 },
});
