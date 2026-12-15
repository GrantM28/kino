/**
 * Watching a live channel. The server tunes it and serves it as HLS; Up and
 * Down change channel, OK shows what's on, Back leaves (and frees the tuner).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, useTVEventHandler, View } from 'react-native';
import { useRemoteKeys } from '../remoteKeys';
import Video from 'react-native-video';
import { useNav } from '../../App';
import { absolute, api, type LiveChannel } from '../api';
import { Focusable } from '../components/Focusable';
import { Button, Loading } from '../components/ui';
import { accentColor, colors, edge, s, type } from '../theme';

function time(ms: number): string {
  const date = new Date(ms);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * Sit 8 seconds behind the newest picture, so a late segment from the tuner
 * doesn't stall playback, and start once 4 seconds are loaded.
 */
const LIVE_BUFFER = {
  minBufferMs: 8000,
  maxBufferMs: 30000,
  bufferForPlaybackMs: 4000,
  bufferForPlaybackAfterRebufferMs: 6000,
  live: { targetOffsetMs: 8000, minOffsetMs: 6000, maxOffsetMs: 20000, minPlaybackSpeed: 1, maxPlaybackSpeed: 1 },
};

export function LivePlayerScreen({ channel: first, channels }: { channel: LiveChannel; channels: LiveChannel[] }) {
  const nav = useNav();
  const [channel, setChannel] = useState(first);
  const [stream, setStream] = useState<{ sessionId: string; playlist: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [buffering, setBuffering] = useState(true);
  const [info, setInfo] = useState(true);
  const session = useRef<string | null>(null);
  const infoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showInfo = useCallback(() => {
    setInfo(true);
    if (infoTimer.current) clearTimeout(infoTimer.current);
    infoTimer.current = setTimeout(() => setInfo(false), 5000);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setStream(null);
    setError(null);
    setBuffering(true);
    showInfo();
    const previous = session.current;
    session.current = null;
    if (previous) api.stopLiveSession(previous).catch(() => {});
    api.watchChannel(channel.id).then(started => {
      if (cancelled) {
        api.stopLiveSession(started.sessionId).catch(() => {});
        return;
      }
      session.current = started.sessionId;
      setStream(started);
    }, problem => !cancelled && setError(problem.message));
    return () => {
      cancelled = true;
    };
  }, [channel.id, showInfo]);

  useEffect(() => () => {
    if (session.current) api.stopLiveSession(session.current).catch(() => {});
  }, []);

  const step = (by: number) => {
    const index = channels.findIndex(entry => entry.id === channel.id);
    const nextChannel = channels[(index + by + channels.length) % channels.length];
    if (nextChannel && nextChannel.id !== channel.id) setChannel(nextChannel);
  };

  // Typing a channel number on the remote's number buttons tunes to it once the typing stops.
  const [typed, setTyped] = useState('');
  const typedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRemoteKeys(key => {
    if (key === 'delete') return setTyped(value => value.slice(0, -1));
    setTyped(value => {
      const entry = (value + key).slice(0, 8);
      if (typedTimer.current) clearTimeout(typedTimer.current);
      typedTimer.current = setTimeout(() => {
        const found = channels.find(other => other.number === entry) ?? channels.find(other => other.number.startsWith(entry));
        if (found && found.id !== channel.id) setChannel(found);
        else if (!found) showInfo();
        setTyped('');
      }, 1500);
      return entry;
    });
  });
  useEffect(() => () => { if (typedTimer.current) clearTimeout(typedTimer.current); }, []);

  useTVEventHandler(event => {
    const kind = event?.eventType;
    if (kind === 'up') step(-1);
    else if (kind === 'down') step(1);
    else if (kind === 'left' || kind === 'right') showInfo();
  });

  const program = channel.now;
  const now = Date.now();
  const part = program ? Math.min(1, Math.max(0, (now - program.start) / (program.end - program.start))) : 0;

  return (
    <View style={styles.screen}>
      {stream ? (
        <Video
          source={{ uri: absolute(stream.playlist), type: 'm3u8', bufferConfig: LIVE_BUFFER }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          // The player draws its own red LIVE badge on live streams; the channel banner already says what's on.
          controlsStyles={{ hideLiveBadge: true }}
          preventsDisplaySleepDuringVideoPlayback
          onLoad={() => setBuffering(false)}
          onProgress={() => setBuffering(false)}
          onBuffer={({ isBuffering }) => setBuffering(isBuffering)}
          onError={() => setError(`${channel.name} isn't coming in right now.`)}
        />
      ) : null}
      {!error && (!stream || buffering) ? <View style={StyleSheet.absoluteFill}><Loading /></View> : null}
      {error ? (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          <Text style={type.heading}>{error}</Text>
          <View style={{ marginTop: s(20), flexDirection: 'row' }}>
            <Button label="Try again" preferred primary onPress={() => setChannel({ ...channel })} />
            <Button label="Back" onPress={nav.pop} />
          </View>
        </View>
      ) : (
        <Focusable preferred grow={false} onPress={showInfo} style={StyleSheet.absoluteFill}>
          <View />
        </Focusable>
      )}
      {typed ? <View style={styles.typed} pointerEvents="none"><Text style={styles.typedText}>{typed}</Text></View> : null}
      {info && !error ? (
        <View style={styles.info} pointerEvents="none">
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={styles.number}>{channel.number}</Text>
            {channel.logo ? <Image source={{ uri: absolute(channel.logo) }} style={styles.logo} resizeMode="contain" /> : null}
            <Text style={type.heading}>{channel.name}</Text>
          </View>
          {program ? (
            <>
              <Text style={[type.title, { marginTop: s(8) }]} numberOfLines={1}>{program.title}</Text>
              <Text style={type.small}>{time(program.start)} – {time(program.end)}{program.subtitle ? `   ${program.subtitle}` : ''}</Text>
              <View style={styles.track}><View style={[styles.fill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} /></View>
            </>
          ) : null}
          {channel.next ? <Text style={[type.small, { marginTop: s(6) }]}>Next at {time(channel.next.start)}: {channel.next.title}</Text> : null}
          <Text style={[type.small, { marginTop: s(10), color: colors.muted }]}>Up and Down change channel, or type its number</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center' },
  info: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: edge.horizontal, paddingVertical: edge.vertical, backgroundColor: 'rgba(0,0,0,0.7)' },
  number: { color: colors.muted, fontSize: s(16), fontWeight: '800', marginRight: s(12) },
  logo: { width: s(56), height: s(30), marginRight: s(12) },
  track: { height: s(3), backgroundColor: 'rgba(255,255,255,0.25)', borderRadius: s(2), marginTop: s(8), width: s(420) },
  fill: { height: '100%', borderRadius: s(2) },
  typed: { position: 'absolute', top: edge.vertical, right: edge.horizontal, backgroundColor: 'rgba(0,0,0,0.75)', paddingHorizontal: s(16), paddingVertical: s(8), borderRadius: s(8) },
  typedText: { color: colors.text, fontSize: s(30), fontWeight: '800', fontVariant: ['tabular-nums'] },
});
