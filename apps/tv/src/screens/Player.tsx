/**
 * The player: the TV's own video player (ExoPlayer on Android, AVPlayer on
 * Apple TV) playing the file as it is when the TV can, or the server's
 * converted stream when it can't.
 *
 * The remote: OK plays and pauses and shows the controls; Left and Right skip
 * back 10 seconds and ahead 30 (as do the remote's rewind and fast-forward
 * keys); Back closes a menu, then the controls, then the player.
 *
 * Like the web player it reports where it is every 10 seconds, which saves
 * the place and lists it in the dashboard's Now playing; the reply carries an
 * admin's message or stop.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, useTVEventHandler, View } from 'react-native';
import Video, { SelectedTrackType, TextTrackType, type OnLoadData, type VideoRef } from 'react-native-video';
import { useBack, useNav } from '../../App';
import { absolute, api, clock, episodeCode, newPlayerId, type ItemDetail, type PlaybackInfo, type PlayerCommand } from '../api';
import { Focusable } from '../components/Focusable';
import { Button, Loading } from '../components/ui';
import { capabilities } from '../device';
import { accentColor, colors, edge, s, type } from '../theme';

const REPORT_EVERY_MS = 10_000;
const HIDE_CONTROLS_MS = 5_000;
const BACK_SECONDS = 10;
const AHEAD_SECONDS = 30;
const SUBTITLE_SIZES = { small: 16, medium: 20, large: 26, xlarge: 32 };

type Panel = 'subtitles' | 'audio' | null;

export function PlayerScreen({ id, start }: { id: number; start: number }) {
  const nav = useNav();
  const preferences = nav.session.preferences;
  const video = useRef<VideoRef>(null);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [startAt, setStartAt] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState(start);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [controls, setControls] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const [subtitle, setSubtitle] = useState<string>('off');
  const [audio, setAudio] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stopped, setStopped] = useState<PlayerCommand | null>(null);
  const [seekTarget, setSeekTarget] = useState<number | null>(null);

  const playerId = useRef(newPlayerId());
  const positionRef = useRef(start);
  const durationRef = useRef(0);
  const pausedRef = useRef(false);
  const playbackRef = useRef<PlaybackInfo | null>(null);
  const lastReport = useRef(0);
  const triedConverting = useRef(false);
  const skippedIntro = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  positionRef.current = position;
  durationRef.current = duration;
  pausedRef.current = paused;

  // ---- Loading ---------------------------------------------------------------------------------

  const requestPlayback = useCallback(async (options: { audio: number | null; from: number; convert?: boolean }) => {
    const caps = await capabilities();
    const next = await api.playback(id, options.convert ? { ...caps, containers: [] } : caps, preferences.quality, options.audio);
    const previous = playbackRef.current?.sessionId;
    if (previous && previous !== next.sessionId) api.stopTranscode(previous).catch(() => {});
    playbackRef.current = next;
    setBuffering(true);
    setStartAt(options.from);
    setPlayback(next);
  }, [id, preferences.quality]);

  useEffect(() => {
    api.item(id).then(loaded => {
      setDetail(loaded);
      const tracks = loaded.subtitles ?? [];
      const wanted = preferences.subtitleLanguage.split('-')[0];
      const match = wanted ? tracks.find(track => track.language?.split('-')[0] === wanted && !track.forced) : undefined;
      const forced = tracks.find(track => track.forced);
      setSubtitle(match ? String(match.id) : forced ? String(forced.id) : 'off');
      const wantedAudio = preferences.audioLanguage.split('-')[0];
      const preferred = wantedAudio ? loaded.audioTracks?.find(track => track.language?.split('-')[0] === wantedAudio) : undefined;
      const order = preferred && !preferred.isDefault ? preferred.order : null;
      setAudio(order);
      return requestPlayback({ audio: order, from: start });
    }).catch(problem => setError(problem instanceof Error ? problem.message : String(problem)));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Reporting where we are ------------------------------------------------------------------

  const report = useCallback(async () => {
    lastReport.current = Date.now();
    const at = positionRef.current;
    if (!durationRef.current || at < 1) return;
    try {
      const reply = await api.saveProgress(id, at, durationRef.current, { player: playerId.current, paused: pausedRef.current, stream: playbackRef.current?.sessionId ?? null });
      const command = reply.command;
      if (command?.kind === 'message') {
        setNotice(`${command.from}: ${command.text}`);
        setTimeout(() => setNotice(null), 12_000);
      }
      if (command?.kind === 'stop') {
        setStopped(command);
        setPaused(true);
      }
    } catch {
      // Offline for a moment; the next report tries again.
    }
  }, [id]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!stopped && Date.now() - lastReport.current >= REPORT_EVERY_MS) report();
    }, 2000);
    return () => clearInterval(timer);
  }, [report, stopped]);

  // Leaving: save the place and let the server stop converting.
  useEffect(() => () => {
    if (!stopped) report();
    const session = playbackRef.current?.sessionId;
    if (session) api.stopTranscode(session).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Controls ------------------------------------------------------------------------------

  const showControls = useCallback(() => {
    setControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!pausedRef.current) setControls(false);
    }, HIDE_CONTROLS_MS);
  }, []);

  useEffect(() => {
    if (!paused && !panel) showControls();
    return undefined;
  }, [paused, panel, showControls]);

  const seekBy = useCallback((seconds: number) => {
    showControls();
    setSeekTarget(current => {
      const from = current ?? positionRef.current;
      const target = Math.max(0, Math.min((durationRef.current || Infinity) - 2, from + seconds));
      if (seekTimer.current) clearTimeout(seekTimer.current);
      // Presses in a row add up; the seek happens once they stop.
      seekTimer.current = setTimeout(() => {
        video.current?.seek(target);
        setPosition(target);
        setSeekTarget(null);
      }, 450);
      return target;
    });
  }, [showControls]);

  const togglePause = useCallback(() => {
    setPaused(current => !current);
    showControls();
  }, [showControls]);

  useTVEventHandler(event => {
    if (stopped || panel || error) return;
    const kind = event?.eventType;
    if (kind === 'playPause') togglePause();
    else if (kind === 'rewind') seekBy(-BACK_SECONDS);
    else if (kind === 'fastForward') seekBy(AHEAD_SECONDS);
    else if (!controls) {
      // With the controls hidden, Left and Right skip and anything else shows them.
      if (kind === 'left') seekBy(-BACK_SECONDS);
      else if (kind === 'right') seekBy(AHEAD_SECONDS);
      else if (kind === 'up' || kind === 'down') showControls();
    } else if (kind === 'left' || kind === 'right' || kind === 'up' || kind === 'down') {
      showControls();
    }
  });

  useBack(() => {
    if (panel) {
      setPanel(null);
      showControls();
      return true;
    }
    if (controls && !paused) {
      setControls(false);
      return true;
    }
    return false;
  }, !stopped);

  // ---- Intro and next episode ------------------------------------------------------------------

  const intro = detail?.markers?.intro;
  const inIntro = !!intro && position >= intro.start && position < intro.end - 1;
  useEffect(() => {
    if (inIntro && preferences.skipIntros && !skippedIntro.current && intro) {
      skippedIntro.current = true;
      video.current?.seek(intro.end);
      setNotice('Skipped the intro');
      setTimeout(() => setNotice(null), 3000);
    }
  }, [inIntro, intro, preferences.skipIntros]);

  const next = detail?.next ?? null;
  const creditsAt = detail?.markers?.credits?.start ?? (duration ? duration - 30 : Infinity);
  const inCredits = !!next && duration > 0 && position >= creditsAt;
  const playNext = useCallback(() => {
    if (next) nav.replace({ name: 'player', id: next.id, start: 0 });
  }, [next, nav]);

  // ---- The video's source ----------------------------------------------------------------------

  const tracks = detail?.subtitles ?? [];
  const source = useMemo(() => {
    if (!playback) return null;
    return {
      uri: absolute(playback.url),
      type: playback.mode === 'hls' ? 'm3u8' : undefined,
      startPosition: startAt > 0 ? Math.floor(startAt * 1000) : undefined,
      textTracks: tracks.map((track, index) => ({
        title: `${index}:${track.label}`,
        language: (track.language?.split('-')[0] ?? 'und') as never,
        type: TextTrackType.VTT,
        uri: absolute(track.url)!,
      })),
    };
    // The tracks are fixed once the title loads; a new source would restart the video.
  }, [playback, startAt, detail]); // eslint-disable-line react-hooks/exhaustive-deps

  const subtitleIndex = tracks.findIndex(track => String(track.id) === subtitle);
  const selectedTextTrack = subtitleIndex >= 0
    ? { type: SelectedTrackType.TITLE, value: `${subtitleIndex}:${tracks[subtitleIndex].label}` }
    : { type: SelectedTrackType.DISABLED };

  const onError = () => {
    // The TV couldn't play the file as it is: ask the server to convert it, once.
    if (playbackRef.current?.mode === 'direct' && !triedConverting.current) {
      triedConverting.current = true;
      requestPlayback({ audio, from: positionRef.current, convert: true }).catch(problem => setError(problem.message));
      return;
    }
    setError("This can't play on this TV right now. Try again, or check the server's dashboard.");
  };

  // ---- Screens ---------------------------------------------------------------------------------

  if (stopped) {
    return (
      <View style={[styles.screen, styles.center]}>
        <Text style={type.title}>Playback stopped</Text>
        <Text style={[type.body, { marginTop: s(8) }]}>{stopped.from} stopped this playback.</Text>
        {stopped.text ? <Text style={[type.heading, { marginTop: s(14), maxWidth: s(520), textAlign: 'center' }]}>“{stopped.text}”</Text> : null}
        <View style={{ marginTop: s(24) }}><Button label="OK" onPress={nav.pop} preferred primary /></View>
      </View>
    );
  }
  if (error) {
    return (
      <View style={[styles.screen, styles.center]}>
        <Text style={[type.heading, { maxWidth: s(560), textAlign: 'center' }]}>{error}</Text>
        <View style={{ flexDirection: 'row', marginTop: s(22) }}>
          <Button label="Try again" preferred primary onPress={() => { setError(null); triedConverting.current = false; requestPlayback({ audio, from: positionRef.current }).catch(problem => setError(problem.message)); }} />
          <Button label="Back" onPress={nav.pop} />
        </View>
      </View>
    );
  }

  const item = detail?.item;
  const heading = item?.kind === 'episode' ? item.showTitle ?? item.title : item?.title ?? '';
  const subheading = item?.kind === 'episode' ? `${episodeCode(item)} · ${item.title}` : item?.year ? String(item.year) : '';
  const shown = seekTarget ?? position;
  const part = duration ? Math.min(1, shown / duration) : 0;

  return (
    <View style={styles.screen}>
      {source ? (
        <Video
          ref={video}
          source={source}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          paused={paused}
          progressUpdateInterval={1000}
          selectedTextTrack={selectedTextTrack as never}
          subtitleStyle={{ fontSize: SUBTITLE_SIZES[preferences.subtitleSize] ?? 20, paddingBottom: s(10) }}
          preventsDisplaySleepDuringVideoPlayback
          onLoad={(data: OnLoadData) => {
            setDuration(data.duration || detail?.item.duration || 0);
            setBuffering(false);
          }}
          onProgress={data => {
            setPosition(data.currentTime);
            if (data.currentTime > 0) setBuffering(false);
          }}
          onBuffer={({ isBuffering }) => setBuffering(isBuffering)}
          onEnd={() => {
            report();
            if (next && preferences.autoplayNext) playNext();
            else nav.pop();
          }}
          onError={onError}
        />
      ) : null}

      {!source || buffering ? <View style={styles.spinner}><Loading /></View> : null}

      {/* Catches the remote's keys while the controls are hidden. */}
      {!controls ? (
        <Focusable preferred grow={false} onPress={togglePause} style={StyleSheet.absoluteFill}>
          <View />
        </Focusable>
      ) : null}

      {inIntro && !preferences.skipIntros && intro ? (
        <View style={styles.corner}>
          <Button label="Skip intro" preferred primary onPress={() => video.current?.seek(intro.end)} />
        </View>
      ) : null}
      {inCredits && next ? (
        <View style={styles.corner}>
          <Button label={`Next: ${episodeCode(next)}`} icon="▶" preferred primary onPress={playNext} />
        </View>
      ) : null}

      {notice ? (
        <View style={styles.notice}><Text style={type.heading}>{notice}</Text></View>
      ) : null}

      {controls ? (
        <View style={styles.overlay} pointerEvents="box-none">
          <View style={styles.top}>
            <Text style={type.title} numberOfLines={1}>{heading}</Text>
            {subheading ? <Text style={[type.body, { marginTop: s(2) }]}>{subheading}</Text> : null}
          </View>
          <View style={styles.bottom}>
            <View style={styles.timeline}>
              <Text style={styles.time}>{clock(shown)}</Text>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} />
              </View>
              <Text style={styles.time}>-{clock(Math.max(0, duration - shown))}</Text>
            </View>
            <View style={styles.buttons}>
              <Button label={`${BACK_SECONDS}`} icon="⟲" onPress={() => seekBy(-BACK_SECONDS)} />
              <Button label={paused ? 'Play' : 'Pause'} icon={paused ? '▶' : '❚❚'} onPress={togglePause} preferred={!panel} primary />
              <Button label={`${AHEAD_SECONDS}`} icon="⟳" onPress={() => seekBy(AHEAD_SECONDS)} />
              {tracks.length ? <Button label="Subtitles" onPress={() => setPanel('subtitles')} /> : null}
              {(detail?.audioTracks?.length ?? 0) > 1 ? <Button label="Audio" onPress={() => setPanel('audio')} /> : null}
              {next ? <Button label="Next episode" onPress={playNext} /> : null}
            </View>
            {playback?.mode === 'hls' ? <Text style={[type.small, { marginTop: s(8) }]}>Converted by the server{playback.reasons[0] ? `: ${playback.reasons[0]}` : ''}</Text> : null}
          </View>
        </View>
      ) : null}

      {panel === 'subtitles' ? (
        <Choices
          title="Subtitles"
          options={[{ key: 'off', label: 'Off' }, ...tracks.map(track => ({ key: String(track.id), label: track.forced ? `${track.label} (forced)` : track.label }))]}
          chosen={subtitle}
          onChoose={key => { setSubtitle(key); setPanel(null); showControls(); }}
        />
      ) : null}
      {panel === 'audio' && detail?.audioTracks ? (
        <Choices
          title="Audio"
          options={detail.audioTracks.map(track => ({ key: String(track.order), label: track.label }))}
          chosen={String(audio ?? detail.audioTracks.find(track => track.isDefault)?.order ?? '')}
          onChoose={key => {
            const order = Number(key);
            setPanel(null);
            if (order === audio) return;
            setAudio(order);
            // The server picks the audio track, so the stream starts again with it, from here.
            requestPlayback({ audio: order, from: positionRef.current }).catch(problem => setError(problem.message));
          }}
        />
      ) : null}
    </View>
  );
}

function Choices({ title, options, chosen, onChoose }: { title: string; options: { key: string; label: string }[]; chosen: string; onChoose: (key: string) => void }) {
  const first = Math.max(0, options.findIndex(option => option.key === chosen));
  return (
    <View style={styles.panel}>
      <Text style={[type.title, { marginBottom: s(12) }]}>{title}</Text>
      <FlatList
        data={options}
        keyExtractor={option => option.key}
        initialScrollIndex={first > 6 ? first : undefined}
        getItemLayout={(_, index) => ({ length: s(40), offset: s(40) * index, index })}
        renderItem={({ item: option, index }) => (
          <Focusable onPress={() => onChoose(option.key)} preferred={index === first} grow={false} style={styles.choice} focusedStyle={{ backgroundColor: colors.text }}>
            {focused => (
              <Text style={[styles.choiceText, focused && { color: colors.background }]} numberOfLines={1}>
                {option.key === chosen ? '✓  ' : '    '}
                {option.label}
              </Text>
            )}
          </Focusable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', padding: s(40) },
  spinner: { ...StyleSheet.absoluteFillObject },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'space-between' },
  top: { paddingHorizontal: edge.horizontal, paddingTop: edge.vertical, paddingBottom: s(30), backgroundColor: 'rgba(0,0,0,0.55)' },
  bottom: { paddingHorizontal: edge.horizontal, paddingBottom: edge.vertical, paddingTop: s(20), backgroundColor: 'rgba(0,0,0,0.6)' },
  timeline: { flexDirection: 'row', alignItems: 'center', marginBottom: s(14) },
  time: { color: colors.text, fontSize: s(12), fontVariant: ['tabular-nums'], width: s(64), textAlign: 'center' },
  track: { flex: 1, height: s(4), borderRadius: s(2), backgroundColor: 'rgba(255,255,255,0.25)', marginHorizontal: s(8) },
  fill: { height: '100%', borderRadius: s(2) },
  buttons: { flexDirection: 'row' },
  corner: { position: 'absolute', right: edge.horizontal, bottom: s(130) },
  notice: { position: 'absolute', top: s(80), alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.8)', paddingHorizontal: s(18), paddingVertical: s(10), borderRadius: s(8), maxWidth: s(640) },
  panel: { position: 'absolute', top: 0, bottom: 0, right: 0, width: s(300), backgroundColor: 'rgba(15,15,17,0.96)', paddingHorizontal: s(20), paddingTop: edge.vertical },
  choice: { height: s(36), justifyContent: 'center', paddingHorizontal: s(10), borderRadius: s(6), marginBottom: s(4) },
  choiceText: { color: colors.text, fontSize: s(13) },
});
