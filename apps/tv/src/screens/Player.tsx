/**
 * The player: the TV's own video player (ExoPlayer on Android, AVPlayer on
 * Apple TV) playing the file as it is when the TV can, or the server's
 * converted stream when it can't.
 *
 * The remote: OK plays and pauses and shows the controls; Left and Right skip
 * back 10 seconds and ahead 30 (as do the remote's rewind and fast-forward
 * keys); Back closes a menu, then the controls, then the player. With the
 * controls up, Up reaches the seek bar, where Left and Right scrub (faster
 * the longer they're held, with a preview frame) and OK jumps there.
 *
 * Like the web player it reports where it is every 10 seconds, which saves
 * the place and lists it in the dashboard's Now playing; the reply carries an
 * admin's message or stop.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, useTVEventHandler, View } from 'react-native';
import { ScrollView } from '../components/Scroll';
import Video, { SelectedTrackType, TextTrackType, type OnLoadData, type VideoRef } from 'react-native-video';
import { useBack, useNav } from '../../App';
import { absolute, api, clock, episodeCode, newPlayerId, type Item, type ItemDetail, type PlaybackInfo, type OnlineSubtitle, type PlayerCommand, type Quality, type TrickplayManifest, LANGUAGE_NAMES } from '../api';
import { Focusable } from '../components/Focusable';
import { Button, ChoiceList, IconButton, Loading, Sheet } from '../components/ui';
import { capabilities } from '../device';
import { accentColor, colors, edge, s, type } from '../theme';

const REPORT_EVERY_MS = 10_000;
const HIDE_CONTROLS_MS = 5_000;
const BACK_SECONDS = 10;
const AHEAD_SECONDS = 30;
const SUBTITLE_SIZES = { small: 16, medium: 20, large: 26, xlarge: 32 };

const QUALITIES: { key: Quality; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'original', label: 'Original' },
  { key: '1080p', label: '1080p' },
  { key: '720p', label: '720p' },
  { key: '480p', label: '480p' },
];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const speedLabel = (speed: number) => (speed === 1 ? 'Normal' : `${speed}×`);

type Panel = 'subtitles' | 'findSubtitles' | 'audio' | 'episodes' | 'settings' | 'quality' | 'speed' | 'info' | null;

/** "Ends at 10:42 PM": when the rest would finish at this speed. */
function endsAt(seconds: number): string {
  const end = new Date(Date.now() + seconds * 1000);
  const hours = end.getHours();
  return `${hours % 12 || 12}:${String(end.getMinutes()).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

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
  const [stopped, setStopped] = useState<(PlayerCommand & { timeUp?: boolean }) | null>(null);
  const [seekTarget, setSeekTarget] = useState<number | null>(null);
  const [quality, setQuality] = useState<Quality>(preferences.quality);
  const [speed, setSpeed] = useState(1);
  const [label, setLabel] = useState('');
  const [scrub, setScrub] = useState<number | null>(null);
  const [onTimeline, setOnTimeline] = useState(false);
  const [trickplay, setTrickplay] = useState<TrickplayManifest | null>(null);
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
  const [episodes, setEpisodes] = useState<Item[] | null>(null);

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
  const qualityRef = useRef(quality);
  const scrubbing = useRef(false);
  const lastScrub = useRef({ at: 0, run: 0 });
  qualityRef.current = quality;
  scrubbing.current = scrub !== null;
  positionRef.current = position;
  durationRef.current = duration;
  pausedRef.current = paused;

  // ---- Loading ---------------------------------------------------------------------------------

  const requestPlayback = useCallback(async (options: { audio: number | null; from: number; convert?: boolean }) => {
    const caps = await capabilities();
    const next = await api.playback(id, options.convert ? { ...caps, containers: [] } : caps, qualityRef.current, options.audio);
    const previous = playbackRef.current?.sessionId;
    if (previous && previous !== next.sessionId) api.stopTranscode(previous).catch(() => {});
    playbackRef.current = next;
    setBuffering(true);
    setStartAt(options.from);
    setPlayback(next);
  }, [id]);

  useEffect(() => {
    api.item(id).then(loaded => {
      setDetail(loaded);
      const tracks = loaded.subtitles ?? [];
      // What was chosen for this show wins over the general setting ('' means off for this show).
      const wanted = (loaded.showTracks?.subtitleLanguage ?? preferences.subtitleLanguage).split('-')[0];
      const match = wanted ? tracks.find(track => track.language?.split('-')[0] === wanted && !track.forced) : undefined;
      const forced = tracks.find(track => track.forced);
      setSubtitle(match ? String(match.id) : forced ? String(forced.id) : 'off');
      const wantedAudio = (loaded.showTracks?.audioLanguage ?? preferences.audioLanguage).split('-')[0];
      const preferred = wantedAudio ? loaded.audioTracks?.find(track => track.language?.split('-')[0] === wantedAudio) : undefined;
      const order = preferred && !preferred.isDefault ? preferred.order : null;
      setAudio(order);
      return requestPlayback({ audio: order, from: start });
    }).catch(problem => setError(problem instanceof Error ? problem.message : String(problem)));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Seek previews: the server makes them on first play, so ask again for a while if they aren't ready.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const load = () => api.trickplay(id).then(result => {
      if (cancelled) return;
      if (result.manifest) setTrickplay(result.manifest);
      else if (!result.ready && ++tries < 30) timer = setTimeout(load, 10_000);
    }, () => {});
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id]);

  // ---- Reporting where we are ------------------------------------------------------------------

  const report = useCallback(async () => {
    lastReport.current = Date.now();
    const at = positionRef.current;
    if (!durationRef.current || at < 1) return;
    try {
      const reply = await api.saveProgress(id, at, durationRef.current, { player: playerId.current, paused: pausedRef.current, stream: playbackRef.current?.sessionId ?? null });
      // Out of screen time: stop, as an admin's stop does, and say why.
      const command = reply.timeUp ? { kind: 'stop' as const, text: reply.timeUp, from: '', timeUp: true } : reply.command;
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
      if (!pausedRef.current && !scrubbing.current) setControls(false);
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

  /** Left and Right on the seek bar: steps grow the longer they're held, 10 s, then 30 s, then a minute. */
  const scrubBy = useCallback((direction: 1 | -1) => {
    showControls();
    const now = Date.now();
    const run = now - lastScrub.current.at < 450 ? lastScrub.current.run + 1 : 0;
    lastScrub.current = { at: now, run };
    const step = run < 5 ? 10 : run < 15 ? 30 : 60;
    setScrub(current => Math.max(0, Math.min(Math.max(0, durationRef.current - 2), (current ?? positionRef.current) + direction * step)));
  }, [showControls]);

  const commitScrub = useCallback(() => {
    if (scrub === null) return togglePause();
    video.current?.seek(scrub);
    setPosition(scrub);
    setScrub(null);
    setPaused(false);
    showControls();
  }, [scrub, togglePause, showControls]);

  useTVEventHandler(event => {
    if (stopped || panel || error) return;
    const kind = event?.eventType;
    if (controls && onTimeline && (kind === 'left' || kind === 'right')) {
      scrubBy(kind === 'left' ? -1 : 1);
      return;
    }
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
      setPanel(current => (current === 'quality' || current === 'speed' || current === 'info' ? 'settings' : null));
      showControls();
      return true;
    }
    if (scrub !== null) {
      setScrub(null);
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

  const openEpisodes = useCallback(() => {
    setPanel('episodes');
    const showId = detail?.item.showId;
    if (!episodes && showId) api.item(showId).then(show => setEpisodes(show.episodes ?? []), () => setEpisodes([]));
  }, [detail, episodes]);

  const changeQuality = (chosen: Quality) => {
    setPanel(null);
    if (chosen === quality) return;
    setQuality(chosen);
    qualityRef.current = chosen;
    // The server picks the quality, so the stream starts again with it, from here.
    requestPlayback({ audio, from: positionRef.current }).catch(problem => setError(problem.message));
  };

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
        <Text style={type.title}>{stopped.timeUp ? "Time's up" : 'Playback stopped'}</Text>
        <Text style={[type.body, { marginTop: s(8) }]}>{stopped.timeUp ? stopped.text : `${stopped.from} stopped this playback.`}</Text>
        {stopped.text && !stopped.timeUp ? <Text style={[type.heading, { marginTop: s(14), maxWidth: s(520), textAlign: 'center' }]}>“{stopped.text}”</Text> : null}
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
  const shown = scrub ?? seekTarget ?? position;
  const part = duration ? Math.min(1, shown / duration) : 0;
  const playedPart = duration ? Math.min(1, position / duration) : 0;
  const audioTracks = detail?.audioTracks ?? [];
  // The show's own subtitle language first (when it isn't Off), then the profile's.
  const findLanguage = (detail?.showTracks?.subtitleLanguage || preferences.subtitleLanguage || 'en').split('-')[0];
  const currentAudio = String(audio ?? audioTracks.find(track => track.isDefault)?.order ?? '');
  const hint = (text: string) => () => setLabel(text);

  return (
    <View style={styles.screen}>
      {source ? (
        <Video
          ref={video}
          source={source}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          paused={paused}
          rate={speed}
          progressUpdateInterval={1000}
          selectedTextTrack={selectedTextTrack as never}
          subtitleStyle={{ fontSize: SUBTITLE_SIZES[preferences.subtitleSize] ?? 20, paddingBottom: s(preferences.subtitlePosition === 'raised' ? 60 : 10) }}
          preventsDisplaySleepDuringVideoPlayback
          onLoad={(data: OnLoadData) => {
            setDuration(data.duration || detail?.item.duration || 0);
            setBuffering(false);
            if (data.naturalSize?.width) setVideoSize({ width: data.naturalSize.width, height: data.naturalSize.height });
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
      {!controls && !panel ? (
        <Focusable preferred grow={false} onPress={togglePause} style={StyleSheet.absoluteFill}>
          <View />
        </Focusable>
      ) : null}

      {inIntro && !preferences.skipIntros && intro ? (
        <View style={styles.corner}>
          <Button label="Skip intro" icon="forward" preferred primary onPress={() => video.current?.seek(intro.end)} />
        </View>
      ) : null}
      {inCredits && next ? (
        <View style={styles.corner}>
          <Button label={`Next: ${episodeCode(next)}`} icon="next" preferred primary onPress={playNext} />
        </View>
      ) : null}

      {notice ? (
        <View style={styles.notice}><Text style={type.heading}>{notice}</Text></View>
      ) : null}

      {controls && !panel ? (
        <View style={styles.overlay} pointerEvents="box-none">
          <View style={styles.top}>
            <View style={{ flex: 1 }}>
              <Text style={type.title} numberOfLines={1}>{heading}</Text>
              {subheading ? <Text style={[type.body, { marginTop: s(2) }]} numberOfLines={1}>{subheading}</Text> : null}
            </View>
            {duration ? <Text style={styles.ends}>Ends at {endsAt((duration - position) / speed)}</Text> : null}
          </View>

          <View style={styles.bottom}>
            {scrub !== null ? <Preview manifest={trickplay} id={id} time={scrub} part={part} /> : null}
            <Focusable
              grow={false}
              onPress={commitScrub}
              onFocus={() => { setOnTimeline(true); setLabel(scrub === null ? 'Left and Right to move, OK to jump' : ''); }}
              onBlur={() => { setOnTimeline(false); setScrub(null); }}
              style={styles.timeline}
              focusedStyle={styles.timelineFocused}
            >
              {focused => (
                <>
                  <Text style={styles.time}>{clock(shown)}</Text>
                  <View style={[styles.track, focused && { height: s(6) }]}>
                    <View style={[styles.fill, { width: `${playedPart * 100}%`, backgroundColor: scrub !== null ? 'rgba(255,255,255,0.45)' : accentColor() }]} />
                    {scrub !== null ? <View style={[styles.fill, styles.scrubFill, { width: `${part * 100}%`, backgroundColor: accentColor() }]} /> : null}
                    {focused ? <View style={[styles.knob, { left: `${part * 100}%` }]} /> : null}
                  </View>
                  <Text style={styles.time}>-{clock(Math.max(0, duration - shown))}</Text>
                </>
              )}
            </Focusable>

            <View style={styles.buttons}>
              <IconButton icon={paused ? 'play' : 'pause'} label={paused ? 'Play' : 'Pause'} onPress={togglePause} onFocus={hint(paused ? 'Play' : 'Pause')} preferred={!panel} size={46} />
              <IconButton icon="replay10" label={`Back ${BACK_SECONDS} seconds`} onPress={() => seekBy(-BACK_SECONDS)} onFocus={hint(`Back ${BACK_SECONDS} seconds`)} />
              <IconButton icon="forward30" label={`Ahead ${AHEAD_SECONDS} seconds`} onPress={() => seekBy(AHEAD_SECONDS)} onFocus={hint(`Ahead ${AHEAD_SECONDS} seconds`)} />
              <IconButton icon="refresh" label="Start over" onPress={() => { video.current?.seek(0); setPosition(0); showControls(); }} onFocus={hint('Start over')} />
              {next ? <IconButton icon="next" label="Next episode" onPress={playNext} onFocus={hint(`Next: ${episodeCode(next)} · ${next.title}`)} /> : null}
              <View style={{ flex: 1 }} />
              <IconButton icon="subtitles" label="Subtitles" on={subtitle !== 'off'} onPress={() => setPanel('subtitles')} onFocus={hint('Subtitles')} />
              {audioTracks.length > 1 ? <IconButton icon="audio" label="Audio" onPress={() => setPanel('audio')} onFocus={hint('Audio')} /> : null}
              {item?.kind === 'episode' ? <IconButton icon="list" label="Episodes" onPress={openEpisodes} onFocus={hint('Episodes')} /> : null}
              <IconButton icon="settings" label="Settings" onPress={() => setPanel('settings')} onFocus={hint('Quality, speed and playback info')} />
            </View>
            <Text style={styles.label} numberOfLines={1}>{label}</Text>
          </View>
        </View>
      ) : null}

      {panel === 'subtitles' ? (
        <Sheet title="Subtitles">
          <ChoiceList
            options={[
              { key: 'off', label: 'Off' },
              ...tracks.map(track => ({ key: String(track.id), label: track.label, note: track.forced ? 'Forced' : undefined })),
              { key: 'find', label: `Find ${LANGUAGE_NAMES[findLanguage] ?? findLanguage} subtitles online`, icon: 'download' as const },
            ]}
            chosen={subtitle}
            onChoose={key => {
              if (key === 'find') return setPanel('findSubtitles');
              setSubtitle(key);
              setPanel(null);
              showControls();
              // In a show, the choice is kept for its other episodes.
              const track = tracks.find(candidate => String(candidate.id) === key);
              const language = key === 'off' ? '' : track?.language && !track.forced ? track.language : null;
              if (item?.kind === 'episode' && language !== null) api.setShowTracks(item.id, { subtitleLanguage: language }).catch(() => {});
            }}
          />
        </Sheet>
      ) : null}
      {panel === 'findSubtitles' && item ? (
        <FindSubtitles
          id={item.id}
          language={findLanguage}
          onAdded={async added => {
            // The new track is loaded with the video, so it starts again from here with it on.
            const loaded = await api.item(id);
            setDetail(loaded);
            setSubtitle(String(added));
            setPanel(null);
            await requestPlayback({ audio, from: positionRef.current });
          }}
        />
      ) : null}
      {panel === 'audio' ? (
        <Sheet title="Audio">
          <ChoiceList
            options={audioTracks.map(track => ({ key: String(track.order), label: track.label, note: track.isDefault ? 'Default' : undefined }))}
            chosen={currentAudio}
            onChoose={key => {
              const order = Number(key);
              setPanel(null);
              if (String(order) === currentAudio) return;
              setAudio(order);
              const language = audioTracks.find(track => track.order === order)?.language;
              if (item?.kind === 'episode' && language) api.setShowTracks(item.id, { audioLanguage: language }).catch(() => {});
              // The server picks the audio track, so the stream starts again with it, from here.
              requestPlayback({ audio: order, from: positionRef.current }).catch(problem => setError(problem.message));
            }}
          />
        </Sheet>
      ) : null}
      {panel === 'episodes' ? (
        <Sheet title={item?.showTitle ?? 'Episodes'} wide>
          {!episodes ? <Loading /> : (
            <ChoiceList
              options={episodes.map(episode => ({ key: String(episode.id), label: `${episodeCode(episode)} · ${episode.title}`, note: episode.progress?.watched ? 'Watched' : undefined }))}
              chosen={String(id)}
              onChoose={key => {
                setPanel(null);
                if (Number(key) !== id) nav.replace({ name: 'player', id: Number(key), start: 0 });
              }}
            />
          )}
        </Sheet>
      ) : null}
      {panel === 'settings' ? (
        <Sheet title="Settings">
          <ChoiceList
            options={[
              { key: 'quality', label: 'Quality', note: QUALITIES.find(option => option.key === quality)?.label, icon: 'settings' },
              { key: 'speed', label: 'Playback speed', note: speedLabel(speed), icon: 'activity' },
              { key: 'info', label: 'Playback info', icon: 'info' },
            ]}
            onChoose={key => setPanel(key as Panel)}
          />
        </Sheet>
      ) : null}
      {panel === 'quality' ? (
        <Sheet title="Quality">
          <ChoiceList options={QUALITIES} chosen={quality} onChoose={key => changeQuality(key as Quality)} />
        </Sheet>
      ) : null}
      {panel === 'speed' ? (
        <Sheet title="Playback speed">
          <ChoiceList
            options={SPEEDS.map(value => ({ key: String(value), label: speedLabel(value) }))}
            chosen={String(speed)}
            onChoose={key => { setSpeed(Number(key)); setPanel(null); showControls(); }}
          />
        </Sheet>
      ) : null}
      {panel === 'info' ? (
        <Sheet title="Playback info" wide>
          <ScrollView>
            <Fact label="Playing" value={playback?.mode === 'hls' ? 'Converted by the server' : 'Direct (the file as it is)'} />
            {playback?.mode === 'hls' && playback.reasons.length ? <Fact label="Why" value={playback.reasons.join(', ')} /> : null}
            <Fact label="Picture" value={videoSize ? `${videoSize.width}×${videoSize.height}` : '—'} />
            {detail?.media ? <Fact label="File" value={`${detail.media.width}×${detail.media.height} · ${detail.media.codec.toUpperCase()}${detail.media.hdr ? ' · HDR' : ''} · ${detail.media.bitDepth}-bit`} /> : null}
            <Fact label="Quality" value={QUALITIES.find(option => option.key === quality)?.label ?? quality} />
            <Fact label="Speed" value={speedLabel(speed)} />
            <Fact label="Audio" value={audioTracks.find(track => String(track.order) === currentAudio)?.label ?? 'Default'} />
            <Fact label="Subtitles" value={tracks.find(track => String(track.id) === subtitle)?.label ?? 'Off'} />
            <Fact label="Position" value={`${clock(position)} of ${clock(duration)}`} />
            <Focusable preferred grow={false} onPress={() => setPanel('settings')} style={{ marginTop: s(10) }} focusedStyle={{ opacity: 1 }}>
              {focused => <Text style={[type.small, { color: focused ? colors.text : colors.muted }]}>‹ Back</Text>}
            </Focusable>
          </ScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

/** The frame at the scrub position, from the server's preview sheets, above the seek bar. */
/** Subtitles found online in a language; choosing one adds it to the title and turns it on. */
function FindSubtitles({ id, language, onAdded }: { id: number; language: string; onAdded: (trackId: number) => Promise<void> }) {
  const [found, setFound] = useState<OnlineSubtitle[] | null>(null);
  const [message, setMessage] = useState<string | null>('Searching…');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    api.searchSubtitles(id, language).then(results => {
      setFound(results);
      setMessage(results.length ? null : `No ${LANGUAGE_NAMES[language] ?? language} subtitles found online.`);
    }, problem => setMessage(problem.message)).finally(() => setBusy(false));
  }, [id, language]);
  return (
    <Sheet title={`${LANGUAGE_NAMES[language] ?? language} subtitles`} wide>
      {message ? <Text style={[type.body, { marginBottom: s(10) }]}>{message}</Text> : null}
      {found?.length ? (
        <ChoiceList
          options={found.slice(0, 30).map(result => ({
            key: String(result.fileId),
            label: result.release || 'Subtitles',
            note: [result.exactMatch ? 'Matches this file' : null, result.hearingImpaired ? 'SDH' : null, `${result.downloads.toLocaleString()} downloads`].filter(Boolean).join(' · '),
            icon: 'download' as const,
          }))}
          onChoose={key => {
            if (busy) return;
            setBusy(true);
            setMessage('Downloading…');
            api.downloadSubtitles(id, Number(key), language).then(added => onAdded(added.id), problem => {
              setMessage(problem.message);
              setBusy(false);
            });
          }}
        />
      ) : null}
    </Sheet>
  );
}

function Preview({ manifest, id, time, part }: { manifest: TrickplayManifest | null; id: number; time: number; part: number }) {
  const width = s(176);
  const left = `${Math.min(88, Math.max(4, part * 100))}%` as const;
  if (!manifest) {
    return <View style={[styles.preview, styles.previewTimeOnly, { left }]}><Text style={styles.previewTime}>{clock(time)}</Text></View>;
  }
  const scale = width / manifest.width;
  const height = Math.round(manifest.height * scale);
  const tile = Math.min(Math.floor(time / manifest.interval), manifest.count - 1);
  const perSheet = manifest.columns * manifest.rows;
  const sheet = Math.floor(tile / perSheet);
  const inSheet = tile % perSheet;
  return (
    <View style={[styles.preview, { left, width, marginLeft: -width / 2 }]}>
      <View style={{ width, height, overflow: 'hidden', backgroundColor: '#000' }}>
        <Image
          source={{ uri: absolute(`/api/items/${id}/trickplay/${sheet}.jpg`) }}
          style={{
            position: 'absolute',
            width: manifest.columns * width,
            height: manifest.rows * height,
            left: -(inSheet % manifest.columns) * width,
            top: -Math.floor(inSheet / manifest.columns) * height,
          }}
          fadeDuration={0}
        />
      </View>
      <Text style={styles.previewTime}>{clock(time)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', padding: s(40) },
  spinner: { ...StyleSheet.absoluteFillObject },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'space-between' },
  top: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: edge.horizontal, paddingTop: edge.vertical, paddingBottom: s(40), experimental_backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.35) 60%, rgba(0,0,0,0) 100%)' },
  ends: { ...type.small, color: colors.soft, marginLeft: s(20), marginTop: s(6) },
  bottom: { paddingHorizontal: edge.horizontal, paddingBottom: s(16), paddingTop: s(60), experimental_backgroundImage: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.55) 55%, rgba(0,0,0,0) 100%)' },
  timeline: { flexDirection: 'row', alignItems: 'center', paddingVertical: s(8), marginBottom: s(10), borderRadius: s(6) },
  timelineFocused: { backgroundColor: 'rgba(255,255,255,0.06)' },
  time: { color: colors.text, fontSize: s(12), fontVariant: ['tabular-nums'], width: s(64), textAlign: 'center' },
  track: { flex: 1, height: s(3), borderRadius: s(3), backgroundColor: 'rgba(255,255,255,0.22)', marginHorizontal: s(8), justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: s(3) },
  scrubFill: { opacity: 0.9 },
  knob: { position: 'absolute', width: s(14), height: s(14), borderRadius: s(7), marginLeft: -s(7), backgroundColor: colors.text },
  buttons: { flexDirection: 'row', alignItems: 'center' },
  label: { ...type.small, color: colors.soft, marginTop: s(8), height: s(14) },
  corner: { position: 'absolute', right: edge.horizontal, bottom: s(150) },
  notice: { position: 'absolute', top: s(80), alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.8)', paddingHorizontal: s(18), paddingVertical: s(10), borderRadius: s(8), maxWidth: s(640) },
  preview: { position: 'absolute', bottom: s(112), alignItems: 'center' },
  previewTimeOnly: { marginLeft: -s(30), width: s(60) },
  previewTime: { color: colors.text, fontSize: s(12), fontWeight: '700', marginTop: s(4), fontVariant: ['tabular-nums'], backgroundColor: 'rgba(0,0,0,0.7)', paddingHorizontal: s(6), paddingVertical: s(2), borderRadius: s(4) },
  fact: { flexDirection: 'row', paddingVertical: s(7), borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.raised },
  factLabel: { color: colors.muted, fontSize: s(11), width: s(90) },
  factValue: { color: colors.text, fontSize: s(12), flex: 1 },
});
