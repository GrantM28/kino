/**
 * Full-screen playback with Kino's own controls.
 *
 * The server decides between direct play and conversion from what this
 * browser reports it can decode. Converted video arrives as HLS: Safari plays
 * it natively and other browsers through hls.js. If a file the server judged
 * playable fails anyway, the player asks again for a converted stream.
 * Changing the audio track or quality asks the server again and resumes at
 * the same moment.
 *
 * Progress is saved every ten seconds and on pause or exit (with `keepalive`
 * so it survives navigation), the conversion session is closed on exit, and
 * at the end of an episode an up-next card counts down to the next one.
 *
 * Episodes where the server found an intro offer Skip intro while it plays
 * (or skip it once by themselves, if the user chose that), and the up-next
 * countdown starts when the credits do, with a button to watch them instead.
 *
 * Watching together (`?room=` in the address): play, pause, seek and the
 * next episode go to the room, and the video follows the room's shared clock,
 * correcting itself when it drifts more than a second away.
 *
 * Keys: Space/K play-pause, ←/→ 10 s, ↑/↓ volume, M mute, F fullscreen,
 * C subtitles, S skip intro, N next episode, Esc back.
 */
import type Hls from 'hls.js';
import { type FormEvent, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, clock, episodeCode, type ItemDetail, type PlaybackInfo, type PlayerCommand, qualityClass, type Quality, type RoomState, type TrickplayManifest } from '../api';
import { detectCapabilities } from '../capabilities';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { PlaybackStats } from '../components/PlaybackStats';
import { describeOffset, SubtitleMenu } from '../components/SubtitleMenu';
import { SubtitleSearch } from '../components/SubtitleSearch';
import { usePreferences } from '../prefs';
import { tvMode } from '../remote';
import { roomFromLocation, roomPosition, type RoomView, useRoom } from '../room';
import { navigate } from '../router';

const SAVE_EVERY_MS = 10_000;

/** An id for this open player, so an admin's stop or message reaches this one and not the same person's other devices. */
function newPlayerId(): string {
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, '0')).join('-');
}
const UP_NEXT_SECONDS = 10;
const HIDE_CONTROLS_MS = 3000;
const QUALITY_LABELS: Record<Quality, string> = { auto: 'Auto', original: 'Original', '1080p': '1080p', '720p': '720p', '480p': '480p' };

/** The ⋯ menu ('more') opens the quality and speed lists inside it. */
type Menu = 'subtitles' | 'subtitle-search' | 'audio' | 'more' | 'quality' | 'speed' | null;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const speedLabel = (speed: number) => (speed === 1 ? 'Normal' : `${speed}×`);

/** How far the video may drift from the room's clock before it jumps back in step. */
const DRIFT_SECONDS = 1;
const TOAST_MS = 5000;

const ACTIONS: Record<RoomState['action'], (state: RoomState) => string> = {
  start: () => '',
  play: () => 'pressed play',
  pause: () => 'paused',
  seek: state => `jumped to ${clock(state.position)}`,
  title: () => 'changed the title',
};

/** The watch-together panel: the invitation, who's here, and the chat. */
function TogetherPanel({ itemId, roomId, room, onStart, onClose }: { itemId: number; roomId: string | null; room: RoomView; onStart: () => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const link = roomId ? `${location.origin}/watch/${itemId}?room=${roomId}` : '';

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [room.messages.length]);

  const start = () => {
    setBusy(true);
    setError('');
    onStart().catch(caught => {
      setError((caught as Error).message);
      setBusy(false);
    });
  };

  const copy = () => {
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }, () => {});
  };

  const send = (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || !roomId) return;
    setText('');
    api.sayInRoom(roomId, message).catch(caught => {
      setText(message);
      setError((caught as Error).message);
    });
  };

  return (
    <aside className="together" aria-label="Watch together" onKeyDown={event => event.stopPropagation()}>
      <div className="panel-head">
        <h2>Watch together</h2>
        <button className="icon-button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
      </div>
      {!roomId ? (
        <>
          <p className="muted small">Start a room and send its link to people on this Kino server. Play, pause and skipping stay in step for everyone. Each person needs their own account and access to this title.</p>
          <button className="primary" disabled={busy} onClick={start}><Icon name="users" size={18} /> Start a room</button>
        </>
      ) : (
        <>
          <label className="small">Invite link
            <span className="together-link">
              <input readOnly value={link} onFocus={event => event.target.select()} />
              <button onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            </span>
          </label>
          {room.ended ? <p className="notice">{room.ended}</p> : !room.connected && <p className="muted small">Reconnecting…</p>}
          <ul className="together-viewers" aria-label="Watching now">
            {room.viewers.map(viewer => (
              <li key={viewer.userId}><Avatar avatar={viewer.avatar} name={viewer.name} size={24} /> {viewer.name}{viewer.userId === room.you && <span className="muted"> (you)</span>}</li>
            ))}
          </ul>
          <ol className="together-chat" ref={list} aria-label="Chat" aria-live="polite">
            {room.messages.map(message => (
              <li key={message.id}>
                <Avatar avatar={message.avatar} name={message.name} size={22} />
                <span><strong>{message.name}</strong> {message.text}</span>
              </li>
            ))}
            {!room.messages.length && <li className="muted small">No messages yet.</li>}
          </ol>
          <form className="together-say" onSubmit={send}>
            <input value={text} onChange={event => setText(event.target.value)} placeholder="Say something" maxLength={500} aria-label="Message" disabled={!!room.ended} />
            <button className="primary" disabled={!text.trim() || !!room.ended}>Send</button>
          </form>
          <button className="ghost" onClick={() => navigate(`/watch/${itemId}`, true)}>Leave room</button>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </aside>
  );
}

function saveOnExit(id: number, position: number, duration: number | null): void {
  if (!position) return;
  void fetch(`/api/items/${id}/progress`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ position, duration }),
    keepalive: true,
  }).catch(() => {});
}

function stopSessionOnExit(sessionId: string | undefined): void {
  if (!sessionId) return;
  void fetch(`/api/transcode/${sessionId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
}

/** The quality class of a converted stream: at the source's own height it keeps the source's width. */
function convertedQuality(height: number, source: { width: number; height: number } | null): string {
  const width = source && height >= source.height ? source.width : Math.round((height * 16) / 9);
  return qualityClass(width, height);
}

/** A file's bytes as base64, in chunks so large files don't overflow the call stack. */
async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function PlayerPage({ id, isAdmin }: { id: number; isAdmin: boolean }) {
  const { preferences, update } = usePreferences();
  const video = useRef<HTMLVideoElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const hls = useRef<Hls | null>(null);
  const playbackRef = useRef<PlaybackInfo | null>(null);
  const lastSaved = useRef(0);
  const hideTimer = useRef(0);
  const triedConversion = useRef(false);
  const roomId = useRef(roomFromLocation()).current;
  const room = useRoom(roomId);
  const roomRef = useRef(room);
  roomRef.current = room;
  const seenChange = useRef<number | null>(null);
  const seenMessage = useRef<number | null>(null);
  const [together, setTogether] = useState(() => !!roomId && sessionStorage.getItem('kino-room-opened') === roomId);
  const [toast, setToast] = useState('');
  const [needsTap, setNeedsTap] = useState(false);

  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [playback, setPlayback] = useState<PlaybackInfo | null>(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('kino-volume') ?? 1));
  const [muted, setMuted] = useState(false);
  const playerIdRef = useRef(newPlayerId());
  /** An admin stopped this playback; the player shows who and why. */
  const [stopped, setStopped] = useState<(PlayerCommand & { timeUp?: boolean }) | null>(null);
  const stoppedRef = useRef(false);
  /** The browser wouldn't start the video with sound, so it started muted; one click turns the sound on. */
  const [soundBlocked, setSoundBlocked] = useState(false);
  /** Whether the next stream to load should start by itself: the first one, outside a room. */
  const autoStart = useRef(!roomId);
  // The next episode reuses this player: it starts by itself too.
  useEffect(() => {
    autoStart.current = !roomId;
  }, [id, roomId]);
  const [fullscreen, setFullscreen] = useState(false);
  const [controls, setControls] = useState(true);
  const [menu, setMenu] = useState<Menu>(null);
  const [subtitle, setSubtitle] = useState<string>('off');
  /** Seconds to shift this title's subtitles by, remembered on this device. */
  const [offset, setOffsetState] = useState(() => Number(localStorage.getItem(`kino-subtitle-offset-${id}`)) || 0);
  const [cuesLoaded, setCuesLoaded] = useState(0);
  const originalTimes = useRef(new WeakMap<TextTrackCue, [number, number]>());
  const subtitleFile = useRef<HTMLInputElement>(null);
  /** Whether this server can search OpenSubtitles; asked only for admins. */
  const [canSearch, setCanSearch] = useState(false);
  useEffect(() => {
    if (isAdmin) api.openSubtitles().then(status => setCanSearch(status.available), () => {});
  }, [isAdmin]);
  const [audio, setAudio] = useState<number | null>(null);
  const [quality, setQuality] = useState<Quality>(preferences.quality);
  const [speed, setSpeed] = useState(1);
  /** Whether the playback stats panel is open; remembered on this device. */
  const [stats, setStatsState] = useState(() => localStorage.getItem('kino-playback-stats') === '1');
  const setStats = (open: boolean) => {
    setStatsState(open);
    localStorage.setItem('kino-playback-stats', open ? '1' : '0');
  };
  const [hover, setHover] = useState<{ x: number; time: number } | null>(null);
  const [trickplay, setTrickplay] = useState<TrickplayManifest | null>(null);

  // Seek previews: the server makes them on first play, so ask again for a while if they aren't ready.
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let attempts = 0;
    const load = async () => {
      const response = await fetch(`/api/items/${id}/trickplay`, { credentials: 'same-origin' }).catch(() => null);
      if (cancelled || !response) return;
      if (response.status === 200) setTrickplay(((await response.json()) as { manifest: TrickplayManifest }).manifest);
      else if (response.status === 202 && ++attempts < 30) timer = window.setTimeout(() => void load(), 10_000);
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id]);
  const [countdown, setCountdown] = useState<number | null>(null);
  /** The user chose to watch this episode's credits, so the countdown waits for the end. */
  const [watchingCredits, setWatchingCredits] = useState(false);
  /** The intro was skipped automatically once; going back to it plays it. */
  const autoSkipped = useRef(false);
  const [notice, setNotice] = useState('');
  const startOver = new URLSearchParams(location.search).get('start') === '0';
  const resumeAt = useRef<number | null>(null);
  /** Whether to keep playing once a switched stream loads. */
  const resumePlaying = useRef(false);

  // ---- Loading ------------------------------------------------------------------

  useEffect(() => {
    api.item(id).then(loaded => {
      setDetail(loaded);
      const progress = loaded.item.progress;
      // In a room the room's clock says where to start.
      resumeAt.current = roomId ? null : !startOver && progress && !progress.watched && progress.position > 5 ? progress.position : 0;
      const tracks = loaded.subtitles ?? [];
      // What was chosen for this show wins over the viewer's general setting ('' means off for this show).
      const wanted = loaded.showTracks?.subtitleLanguage ?? preferences.subtitleLanguage;
      const match = wanted ? tracks.find(track => track.language?.split('-')[0] === wanted.split('-')[0] && !track.forced) : undefined;
      const forced = tracks.find(track => track.forced);
      setSubtitle(match ? String(match.id) : forced ? String(forced.id) : 'off');
    }, caught => setError((caught as Error).message));
    // Preferences are read once at start; later changes come from the menus.
  }, [id]);

  const requestPlayback = useCallback(async (options: { audio: number | null; quality: Quality; forceConvert?: boolean }) => {
    const caps = detectCapabilities();
    const capabilities = options.forceConvert ? { ...caps, containers: [] } : caps;
    const next = await api.playback(id, capabilities, options.quality, options.audio);
    stopSessionOnExit(playbackRef.current?.sessionId);
    playbackRef.current = next;
    setPlayback(next);
    if (next.audio !== null && options.audio === null) setAudio(next.audio);
  }, [id]);

  useEffect(() => {
    if (!detail) return;
    // The viewer's audio language, when the file has it and doesn't already play it by default.
    const wanted = (detail.showTracks?.audioLanguage ?? preferences.audioLanguage).split('-')[0];
    const preferred = wanted ? detail.audioTracks?.find(track => track.language?.split('-')[0] === wanted) : undefined;
    const audioOrder = preferred && !preferred.isDefault ? preferred.order : null;
    if (audioOrder !== null) setAudio(audioOrder);
    requestPlayback({ audio: audioOrder, quality }).catch(caught => setError((caught as Error).message));
    // Only on first load (not when the subtitle list changes); audio and quality changes call requestPlayback themselves.
  }, [detail?.item.id]);

  // Attach the stream to the video element whenever the playback URL changes.
  useEffect(() => {
    const element = video.current;
    if (!element || !playback) return;
    let cancelled = false;
    hls.current?.destroy();
    hls.current = null;
    setWaiting(true);
    if (playback.mode === 'hls' && !detectCapabilities().nativeHls) {
      void import('hls.js').then(({ default: HlsClass }) => {
        if (cancelled) return;
        if (!HlsClass.isSupported()) {
          setError("This browser can't play converted video.");
          return;
        }
        const instance = new HlsClass({ maxBufferLength: 60, backBufferLength: 60, xhrSetup: xhr => { xhr.withCredentials = true; } });
        instance.on(HlsClass.Events.ERROR, (_event, data) => {
          if (data.fatal) setError(`Playback stopped: ${data.details}. The server may be busy converting.`);
        });
        instance.loadSource(playback.url);
        instance.attachMedia(element);
        hls.current = instance;
      });
    } else {
      element.src = playback.url;
    }
    return () => {
      cancelled = true;
    };
  }, [playback]);

  // Leaving the player: save the position and end any conversion.
  useEffect(() => {
    const leave = () => {
      const element = video.current;
      if (element) saveOnExit(id, element.currentTime, Number.isFinite(element.duration) ? element.duration : null);
    };
    const onHide = () => document.visibilityState === 'hidden' && leave();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', leave);
      leave();
      hls.current?.destroy();
      stopSessionOnExit(playbackRef.current?.sessionId);
    };
  }, [id]);

  // ---- Subtitles --------------------------------------------------------------------

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    for (const track of Array.from(element.textTracks)) {
      track.mode = track.id === `kino-sub-${subtitle}` ? 'showing' : 'disabled';
    }
  }, [subtitle, detail, playback]);

  // React doesn't report <track> loads, so listen for them: a track's cues exist only once it has loaded.
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const loaded = () => setCuesLoaded(count => count + 1);
    const tracks = Array.from(element.querySelectorAll('track'));
    for (const track of tracks) track.addEventListener('load', loaded);
    return () => {
      for (const track of tracks) track.removeEventListener('load', loaded);
    };
  }, [detail, playback]);

  // Timing and position are applied to the cues themselves, which browsers allow changing while they show.
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    for (const track of Array.from(element.textTracks)) {
      for (const cue of Array.from(track.cues ?? [])) {
        let times = originalTimes.current.get(cue);
        if (!times) {
          times = [cue.startTime, cue.endTime];
          originalTimes.current.set(cue, times);
        }
        cue.startTime = Math.max(0, times[0] + offset);
        cue.endTime = Math.max(0, times[1] + offset);
        if ('line' in cue) (cue as VTTCue).line = preferences.subtitlePosition === 'raised' ? -4 : 'auto';
      }
    }
  }, [offset, preferences.subtitlePosition, cuesLoaded, subtitle]);

  /** Shows a new set of subtitle tracks, switching to `select` if given. */
  const showSubtitles = (list: ItemDetail['subtitles'], select?: number) => {
    setDetail(current => (current ? { ...current, subtitles: list } : current));
    if (select !== undefined) setSubtitle(String(select));
  };

  const addSubtitleFile = async (file: File) => {
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('That subtitle file is too large.');
      const result = await api.addSubtitles(id, file.name, await toBase64(file));
      showSubtitles(result.subtitles, result.id);
      setToast('Subtitles added');
    } catch (caught) {
      setNotice((caught as Error).message);
    }
  };

  const removeSubtitleTrack = (trackId: number) => {
    api.removeSubtitles(trackId).then(result => {
      if (subtitle === String(trackId)) setSubtitle('off');
      showSubtitles(result.subtitles);
    }, caught => setNotice((caught as Error).message));
  };

  const setOffset = (next: number) => {
    const value = Math.max(-60, Math.min(60, Math.round(next * 10) / 10));
    setOffsetState(value);
    if (value) localStorage.setItem(`kino-subtitle-offset-${id}`, String(value));
    else localStorage.removeItem(`kino-subtitle-offset-${id}`);
    return value;
  };

  // ---- Controls ----------------------------------------------------------------------

  const save = useCallback(() => {
    const element = video.current;
    if (!element?.currentTime || stoppedRef.current) return;
    lastSaved.current = Date.now();
    void api.saveProgress(id, element.currentTime, Number.isFinite(element.duration) ? element.duration : null, {
      player: playerIdRef.current,
      paused: element.paused,
      stream: playbackRef.current?.sessionId ?? null,
    }).then(reply => {
      // Out of screen time, the server says so and the player stops like an admin's stop.
      const command = reply.timeUp ? { kind: 'stop' as const, text: reply.timeUp, from: '', timeUp: true } : reply.command;
      if (!command) return;
      if (command.kind === 'message') {
        setNotice(`${command.from}: ${command.text}`);
        return;
      }
      // Stopped by an admin (or screen time): let go of the stream, and say so.
      stoppedRef.current = true;
      setStopped(command);
      const current = video.current;
      hls.current?.destroy();
      hls.current = null;
      if (current) {
        current.pause();
        current.removeAttribute('src');
        current.load();
      }
    }, () => {});
  }, [id]);
  // Paused players still report, so the dashboard keeps them and a stop or message still arrives.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (video.current?.paused && !video.current.ended && Date.now() - lastSaved.current > SAVE_EVERY_MS) save();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [save]);

  // ---- Watching together ----------------------------------------------------------------

  /** Brings the video in step with the room: the right moment, playing or paused. */
  const followRoom = useCallback(() => {
    const element = video.current;
    const current = roomRef.current;
    if (!element || !current.state || current.state.itemId !== id || element.readyState < 1 || element.seeking) return;
    const target = roomPosition(current);
    const length = Number.isFinite(element.duration) ? element.duration : Infinity;
    if (target >= length - 1) {
      // The room has run past the end: stay at the end rather than replay it.
      if (!element.paused) element.pause();
      return;
    }
    if (Math.abs(element.currentTime - target) > DRIFT_SECONDS) element.currentTime = target;
    if (current.state.playing && element.paused) void element.play().then(() => setNeedsTap(false), () => setNeedsTap(true));
    else if (!current.state.playing && !element.paused) element.pause();
  }, [id]);

  /** Tells the room about a change made here; the room then tells everyone. */
  const shareState = useCallback((playing: boolean, position: number) => {
    if (!roomId) return;
    api.setRoomState(roomId, { playing, position }).catch(caught => setNotice((caught as Error).message));
  }, [roomId]);

  useEffect(() => {
    const state = room.state;
    if (!roomId || !state) return;
    if (state.itemId !== id) {
      navigate(`/watch/${state.itemId}?room=${roomId}`, true);
      return;
    }
    followRoom();
    // Say what someone else did, but not for the snapshot that greets a new arrival.
    if (seenChange.current !== null && state.at > seenChange.current && state.byId !== room.you && state.by) setToast(`${state.by} ${ACTIONS[state.action](state)}`);
    seenChange.current = Math.max(seenChange.current ?? 0, state.at);
  }, [room.state]);

  useEffect(() => {
    const last = room.messages[room.messages.length - 1];
    if (!last) return;
    if (seenMessage.current !== null && last.id > seenMessage.current && last.userId !== room.you && !together) setToast(`${last.name}: ${last.text}`);
    seenMessage.current = Math.max(seenMessage.current ?? 0, last.id);
  }, [room.messages]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Check for drift now and then: devices play at slightly different speeds.
  useEffect(() => {
    if (!roomId) return;
    const timer = window.setInterval(() => {
      if ((video.current?.readyState ?? 0) >= 3) followRoom();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [roomId, followRoom]);

  const startRoom = async () => {
    const snapshot = await api.createRoom(id, video.current?.currentTime ?? 0);
    sessionStorage.setItem('kino-room-opened', snapshot.id);
    navigate(`/watch/${id}?room=${snapshot.id}`, true);
  };

  const wake = useCallback(() => {
    setControls(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (!video.current?.paused) {
        setControls(false);
        setMenu(null);
        // On a remote, hidden controls let go of focus so the arrows seek again.
        if (tvMode() && document.activeElement instanceof HTMLElement && document.activeElement.closest('.player')) document.activeElement.blur();
      }
    }, HIDE_CONTROLS_MS);
  }, []);

  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (roomId && element.paused && room.state?.playing) {
      // The room is already playing (this browser held back autoplay): catch up, quietly.
      setNeedsTap(false);
      void element.play().then(followRoom, () => {});
      return;
    }
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
    // play() and pause() change `paused` at once, so this is the new state.
    shareState(!element.paused, element.currentTime);
  };

  const seek = (seconds: number) => {
    const element = video.current;
    if (!element) return;
    element.currentTime = Math.max(0, Math.min((element.duration || seconds) - 0.5, seconds));
    shareState(!element.paused, element.currentTime);
    wake();
  };

  const setLevel = (next: number) => {
    const element = video.current;
    if (!element) return;
    const level = Math.max(0, Math.min(1, next));
    element.volume = level;
    element.muted = level === 0;
    localStorage.setItem('kino-volume', String(level));
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void shell.current?.requestFullscreen().catch(() => {});
  };

  const exit = useCallback(() => {
    const item = detail?.item;
    navigate(item ? `/item/${item.showId ?? item.id}` : '/');
  }, [detail]);

  const playNext = useCallback(() => {
    const next = detail?.next;
    if (!next) return;
    if (!roomId) {
      navigate(`/watch/${next.id}`, true);
      return;
    }
    // Everyone moves on together, so the room decides; it refuses an episode someone here may not see.
    setCountdown(null);
    api.setRoomState(roomId, { playing: true, position: 0, itemId: next.id }).then(
      () => navigate(`/watch/${next.id}?room=${roomId}`, true),
      caught => setNotice((caught as Error).message),
    );
  }, [detail, roomId]);

  const changeAudio = (order: number) => {
    setMenu(null);
    if (order === audio) return;
    const previous = audio;
    resumeAt.current = video.current?.currentTime ?? 0;
    resumePlaying.current = !!video.current && !video.current.paused;
    setAudio(order);
    const language = detail?.audioTracks?.find(track => track.order === order)?.language;
    // In a show the choice is kept for its other episodes; for a movie it becomes the general setting.
    if (language && detail?.item.kind === 'episode') void api.setShowTracks(detail.item.id, { audioLanguage: language }).catch(() => {});
    else if (language) void update({ audioLanguage: language }).catch(() => {});
    requestPlayback({ audio: order, quality }).catch(caught => {
      // Keep playing what already works; say why the switch didn't happen.
      resumeAt.current = null;
      resumePlaying.current = false;
      setAudio(previous);
      setNotice((caught as Error).message);
    });
  };

  const changeQuality = (next: Quality) => {
    setMenu(null);
    if (next === quality) return;
    const previous = quality;
    resumeAt.current = video.current?.currentTime ?? 0;
    resumePlaying.current = !!video.current && !video.current.paused;
    setQuality(next);
    requestPlayback({ audio, quality: next }).then(
      () => void update({ quality: next }).catch(() => {}),
      caught => {
        resumeAt.current = null;
        resumePlaying.current = false;
        setQuality(previous);
        setNotice((caught as Error).message);
      },
    );
  };

  const changeSpeed = (next: number) => {
    setMenu(null);
    setSpeed(next);
  };
  // The default rate carries over when a new stream loads (a quality or audio change).
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.defaultPlaybackRate = speed;
    element.playbackRate = speed;
  }, [speed, playback]);

  const changeSubtitle = (value: string) => {
    // The menu stays open: timing and look are set there next.
    setSubtitle(value);
    const track = detail?.subtitles?.find(candidate => String(candidate.id) === value);
    const language = value === 'off' ? '' : track?.language && !track.forced ? track.language : null;
    if (language === null) return;
    if (detail?.item.kind === 'episode') void api.setShowTracks(detail.item.id, { subtitleLanguage: language }).catch(() => {});
    else void update({ subtitleLanguage: language }).catch(() => {});
  };

  useEffect(() => {
    const onFullscreen = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const element = video.current;
      if (!element || event.defaultPrevented || (event.target as HTMLElement).tagName === 'INPUT') return;
      const key = event.key.toLowerCase();
      const handled = true;
      const tv = tvMode();
      const control = document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement.tagName !== 'VIDEO' && !!document.activeElement.closest('.player');
      // Remote media keys.
      if (key === 'mediaplaypause' || (key === 'mediaplay' && element.paused) || (key === 'mediapause' && !element.paused)) toggle();
      else if (key === 'mediafastforward') seek(element.currentTime + 30);
      else if (key === 'mediarewind') seek(element.currentTime - 30);
      else if (key === 'mediatracknext') playNext();
      else if (key === 'mediastop') exit();
      // On a remote, OK plays and pauses, and up or down bring up the controls on the play button.
      else if (tv && key === 'enter' && !control) toggle();
      else if (tv && (key === 'arrowup' || key === 'arrowdown') && !control) {
        wake();
        window.setTimeout(() => document.querySelector<HTMLElement>('.player .control-row button')?.focus());
      } else if (tv && control && (key.startsWith('arrow') || key === 'enter')) {
        wake();
        return;
      } else if (key === ' ' || key === 'k') toggle();
      else if (key === 'arrowleft') seek(element.currentTime - 10);
      else if (key === 'arrowright') seek(element.currentTime + 10);
      else if (key === 'arrowup') setLevel(element.volume + 0.1);
      else if (key === 'arrowdown') setLevel(element.volume - 0.1);
      else if (key === 'm') element.muted = !element.muted;
      else if (key === 'f') toggleFullscreen();
      else if (key === 'n') playNext();
      else if (key === 's' && inIntro) skipIntro();
      else if (key === 'g' || key === 'h') {
        const value = setOffset(offset + (key === 'g' ? -0.1 : 0.1));
        setToast(`Subtitles: ${describeOffset(value).toLowerCase()}`);
      } else if (key === 'c') {
        const first = detail?.subtitles?.[0];
        changeSubtitle(subtitle === 'off' && first ? String(first.id) : 'off');
      } else if (key === 'escape' && !document.fullscreenElement) {
        if (menu) setMenu(null);
        else if (together) setTogether(false);
        else exit();
      } else return;
      if (handled) {
        event.preventDefault();
        wake();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Count down to the next episode once this one ends.
  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      playNext();
      return;
    }
    const timer = window.setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown, playNext]);

  // ---- Intro and credits ----------------------------------------------------------------

  const intro = detail?.markers?.intro;
  const credits = detail?.markers?.credits;
  // The last second of the intro isn't worth a button.
  const inIntro = !!intro && time >= intro.start && time < intro.end - 1;
  const skipIntro = () => {
    if (intro) seek(intro.end);
  };

  // In a room a skip moves everyone, so one person's setting doesn't decide it: the button is there for all.
  useEffect(() => {
    if (inIntro && preferences.skipIntros && !roomId && !autoSkipped.current) {
      autoSkipped.current = true;
      skipIntro();
    }
  });

  // The credits are rolling: count down to the next episode now rather than at the very end.
  const inCredits = !!credits && time >= credits.start && time < credits.end;
  useEffect(() => {
    if (inCredits && detail?.next && preferences.autoplayNext && !watchingCredits && countdown === null && playing) setCountdown(UP_NEXT_SECONDS);
  }, [inCredits, detail, preferences.autoplayNext, watchingCredits, countdown, playing]);

  // ---- Rendering ----------------------------------------------------------------------

  if (error) {
    return (
      <div className="center-screen player-bg">
        <Icon name="info" size={36} />
        <p className="error" style={{ maxWidth: 520, textAlign: 'center' }}>{error}</p>
        <div className="actions"><button onClick={exit}>Go back</button></div>
      </div>
    );
  }
  if (!detail) return <div className="center-screen player-bg"><div className="spinner" /></div>;
  const { item, next } = detail;
  const total = duration || item.duration || 0;
  const percent = total ? (time / total) * 100 : 0;
  const bufferedPercent = total ? (buffered / total) * 100 : 0;
  const subtitles = detail.subtitles ?? [];
  const audioTracks = detail.audioTracks ?? [];

  const onSeekBar = (event: ReactMouseEvent<HTMLDivElement>, commit: boolean) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    if (commit) seek(ratio * total);
    else setHover({ x: event.clientX - rect.left, time: ratio * total });
  };

  return (
    <div
      ref={shell}
      className={`player${controls || !playing ? ' show-controls' : ''}${together ? ' with-together' : ''}`}
      onMouseMove={wake}
      onTouchStart={wake}
      data-subtitle-size={preferences.subtitleSize}
      data-subtitle-color={preferences.subtitleColor}
      data-subtitle-background={preferences.subtitleBackground}
    >
      <video
        ref={video}
        playsInline
        autoPlay={!roomId}
        preload="auto"
        onClick={toggle}
        onDoubleClick={toggleFullscreen}
        onLoadedMetadata={() => {
          const element = video.current!;
          element.volume = volume;
          setDuration(Number.isFinite(element.duration) ? element.duration : 0);
          if (resumeAt.current) {
            element.currentTime = resumeAt.current;
            resumeAt.current = null;
          }
          // Starting is asked for here rather than left to the autoplay attribute, which fails silently when
          // the browser blocks sound (as Firefox does once the click that opened the player is a few seconds old).
          // Then it starts muted, which browsers allow, and offers the sound back.
          if (autoStart.current) {
            autoStart.current = false;
            if (element.paused) {
              element.play().catch((caught: Error) => {
                if (caught.name !== 'NotAllowedError' || !video.current) return;
                video.current.muted = true;
                video.current.play().then(() => setSoundBlocked(true), () => {});
              });
            }
          }
          // A new stream after an audio or quality switch: carry on if it was playing (autoplay alone doesn't always).
          if (resumePlaying.current) {
            resumePlaying.current = false;
            void element.play().catch(() => {});
          }
          followRoom();
        }}
        onDurationChange={() => setDuration(Number.isFinite(video.current!.duration) ? video.current!.duration : 0)}
        onTimeUpdate={() => {
          const element = video.current!;
          setTime(element.currentTime);
          if (element.buffered.length) setBuffered(element.buffered.end(element.buffered.length - 1));
          if (Date.now() - lastSaved.current > SAVE_EVERY_MS) save();
        }}
        onPlay={() => { setPlaying(true); wake(); }}
        onPause={() => { setPlaying(false); setControls(true); save(); }}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onVolumeChange={() => {
          setVolume(video.current!.volume);
          setMuted(video.current!.muted);
          if (!video.current!.muted) setSoundBlocked(false);
        }}
        onEnded={() => {
          save();
          if (next && preferences.autoplayNext && countdown === null) setCountdown(UP_NEXT_SECONDS);
        }}
        onError={() => {
          // The file looked playable but wasn't: ask for a converted stream once.
          if (playback?.mode === 'direct' && !triedConversion.current) {
            triedConversion.current = true;
            resumeAt.current = video.current?.currentTime || resumeAt.current;
            requestPlayback({ audio, quality, forceConvert: true }).catch(caught => setError((caught as Error).message));
          } else if (playback?.mode === 'direct') {
            setError("This video couldn't be played. The file may be damaged or in a format the server can't convert.");
          }
        }}
      >
        {subtitles.map(track => (
          <track key={track.id} id={`kino-sub-${track.id}`} kind="subtitles" src={track.url} label={track.label} srcLang={track.language ?? undefined} />
        ))}
      </video>

      {waiting && playing && <div className="player-spinner"><div className="spinner" /></div>}
      {stopped && (
        <div className="player-stopped" role="alertdialog" aria-label="Playback stopped">
          <div>
            {stopped.timeUp ? (
              <>
                <h2>Time's up</h2>
                <p>{stopped.text}</p>
              </>
            ) : (
              <>
                <h2>Playback stopped</h2>
                <p>{stopped.from} stopped this playback.</p>
                {stopped.text && <blockquote>{stopped.text}</blockquote>}
              </>
            )}
            <button className="primary" onClick={exit} autoFocus>OK</button>
          </div>
        </div>
      )}
      {notice && (
        <div className="player-notice" role="alert">
          <Icon name="info" size={18} /> <span>{notice}</span>
          <button className="icon-button small" onClick={() => setNotice('')} aria-label="Dismiss"><Icon name="close" size={16} /></button>
        </div>
      )}
      {toast && <div className="player-toast" role="status">{toast}</div>}
      {soundBlocked && (
        <button className="player-notice together-join" onClick={() => { if (video.current) video.current.muted = false; setSoundBlocked(false); }}>
          <Icon name="mute" size={18} /> Your browser started this without sound. Click to turn the sound on.
        </button>
      )}
      {needsTap && (
        <button className="player-notice together-join" onClick={toggle}><Icon name="play" size={18} /> The room is playing. Tap to join in.</button>
      )}
      {!playing && !waiting && countdown === null && (
        <button className="big-play" onClick={toggle} aria-label="Play"><Icon name="play" size={44} /></button>
      )}

      <div className="player-top">
        <button className="icon-button" onClick={exit} aria-label="Back"><Icon name="back" size={26} /></button>
        <div className="player-heading">
          <div className="player-title">{item.kind === 'episode' ? item.showTitle : item.title}</div>
          {item.kind === 'episode' && <div className="muted">{episodeCode(item)} · {item.title}</div>}
        </div>
        <button className={roomId ? 'icon-button on' : 'icon-button'} onClick={() => setTogether(!together)} aria-label="Watch together" aria-expanded={together} title="Watch together">
          <Icon name="users" size={22} />{roomId && room.viewers.length > 0 && <span className="together-count">{room.viewers.length}</span>}
        </button>
        {playback?.mode === 'hls' && (
          <span className="pill converting" title={playback.reasons.join('; ')}>{playback.videoCopied ? 'Remuxing · original video' : `Converting${playback.height ? ` · ${convertedQuality(playback.height, detail?.media ?? null)}` : ''}`}</span>
        )}
      </div>

      <div className="player-bottom">
        <div className="seek" onClick={event => onSeekBar(event, true)} onMouseMove={event => onSeekBar(event, false)} onMouseLeave={() => setHover(null)}
          role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(time)} aria-valuetext={clock(time)} tabIndex={-1}>
          <div className="seek-track">
            <div className="seek-buffered" style={{ width: `${bufferedPercent}%` }} />
            <div className="seek-played" style={{ width: `${percent}%` }} />
            <div className="seek-thumb" style={{ left: `${percent}%` }} />
          </div>
          {hover && (() => {
            const tile = trickplay ? Math.min(Math.floor(hover.time / trickplay.interval), trickplay.count - 1) : -1;
            const perSheet = trickplay ? trickplay.columns * trickplay.rows : 1;
            return (
              <div className="seek-tooltip" style={{ left: hover.x }}>
                {trickplay && tile >= 0 && (
                  <div
                    className="seek-thumb-preview"
                    style={{
                      width: trickplay.width,
                      height: trickplay.height,
                      backgroundImage: `url(/api/items/${id}/trickplay/${Math.floor(tile / perSheet)}.jpg)`,
                      backgroundPosition: `-${(tile % perSheet % trickplay.columns) * trickplay.width}px -${Math.floor((tile % perSheet) / trickplay.columns) * trickplay.height}px`,
                    }}
                  />
                )}
                <span>{clock(hover.time)}</span>
              </div>
            );
          })()}
        </div>
        <div className="control-row">
          <button className="icon-button" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} size={26} /></button>
          <button className="icon-button" onClick={() => seek(time - 10)} aria-label="Back 10 seconds"><Icon name="rewind" size={22} /></button>
          <button className="icon-button" onClick={() => seek(time + 10)} aria-label="Forward 10 seconds"><Icon name="skip" size={22} /></button>
          {next && <button className="icon-button" onClick={playNext} aria-label="Next episode" title={`Next: ${episodeCode(next)} ${next.title}`}><Icon name="next" size={22} /></button>}
          <div className="volume">
            <button className="icon-button" onClick={() => (video.current!.muted = !muted)} aria-label={muted ? 'Unmute' : 'Mute'}><Icon name={muted || volume === 0 ? 'mute' : 'volume'} size={22} /></button>
            <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={event => setLevel(Number(event.target.value))} aria-label="Volume" />
          </div>
          <span className="time">{clock(time)} <span className="muted">/ {clock(total)}</span></span>
          <div className="spacer" />

          <input ref={subtitleFile} type="file" accept=".srt,.vtt,text/vtt,application/x-subrip" hidden onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void addSubtitleFile(file);
          }} />
          <div className="control-menu">
            <button className={subtitle !== 'off' ? 'icon-button on' : 'icon-button'} onClick={() => setMenu(menu === 'subtitles' || menu === 'subtitle-search' ? null : 'subtitles')} aria-label="Subtitles" aria-expanded={menu === 'subtitles' || menu === 'subtitle-search'}><Icon name="subtitles" size={22} /></button>
            {menu === 'subtitles' && (
              <SubtitleMenu
                tracks={subtitles}
                selected={subtitle}
                onSelect={changeSubtitle}
                offset={offset}
                onOffset={setOffset}
                look={preferences}
                onLook={change => void update(change).catch(caught => setNotice((caught as Error).message))}
                onAddFile={isAdmin && detail.item.kind !== 'show' ? () => subtitleFile.current?.click() : null}
                onRemove={isAdmin ? removeSubtitleTrack : null}
                onSearch={isAdmin && canSearch && detail.item.kind !== 'show' ? () => setMenu('subtitle-search') : null}
              />
            )}
            {menu === 'subtitle-search' && (
              <SubtitleSearch
                itemId={id}
                language={preferences.subtitleLanguage || navigator.language || 'en'}
                onBack={() => setMenu('subtitles')}
                onAdded={(list, added, remaining) => {
                  showSubtitles(list, added);
                  setMenu(null);
                  setToast(remaining === null ? 'Subtitles added' : `Subtitles added · ${remaining} downloads left today`);
                }}
              />
            )}
          </div>

          {audioTracks.length > 0 && (
            <div className="control-menu">
              <button className="icon-button" onClick={() => setMenu(menu === 'audio' ? null : 'audio')} aria-label="Audio track" aria-expanded={menu === 'audio'}><Icon name="audio" size={22} /></button>
              {menu === 'audio' && (
                <div className="popover" role="menu">
                  <div className="popover-title">Audio</div>
                  {audioTracks.map(track => (
                    <button key={track.order} role="menuitemradio" aria-checked={audio === track.order} onClick={() => changeAudio(track.order)}>
                      {audio === track.order && <Icon name="check" size={16} />} {track.label || `Track ${track.order + 1}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="control-menu">
            <button className={menu === 'more' || menu === 'quality' || menu === 'speed' ? 'icon-button on' : 'icon-button'} onClick={() => setMenu(menu === 'more' || menu === 'quality' || menu === 'speed' ? null : 'more')} aria-label="More options" aria-haspopup="menu" aria-expanded={menu === 'more' || menu === 'quality' || menu === 'speed'} title="More options"><Icon name="more-vertical" size={22} /></button>
            {menu === 'more' && (
              <div className="popover player-more" role="menu">
                <button role="menuitem" onClick={() => setMenu('quality')}>
                  <Icon name="settings" size={16} /> Quality <span className="popover-value">{QUALITY_LABELS[quality]} <Icon name="forward" size={14} /></span>
                </button>
                {!roomId && (
                  <button role="menuitem" onClick={() => setMenu('speed')}>
                    <Icon name="activity" size={16} /> Playback speed <span className="popover-value">{speedLabel(speed)} <Icon name="forward" size={14} /></span>
                  </button>
                )}
                <button role="menuitemcheckbox" aria-checked={stats} onClick={() => { setStats(!stats); setMenu(null); }}>
                  <Icon name="info" size={16} /> Playback stats <span className="popover-value">{stats ? 'On' : 'Off'}</span>
                </button>
              </div>
            )}
            {menu === 'quality' && (
              <div className="popover" role="menu">
                <button className="popover-back" onClick={() => setMenu('more')}><Icon name="back" size={16} /> Quality</button>
                {(Object.keys(QUALITY_LABELS) as Quality[]).map(option => (
                  <button key={option} role="menuitemradio" aria-checked={quality === option} onClick={() => changeQuality(option)}>
                    {quality === option && <Icon name="check" size={16} />} {QUALITY_LABELS[option]}
                  </button>
                ))}
                <div className="popover-note">{playback?.mode === 'hls' ? `${playback.videoCopied ? 'Video copied, not re-encoded' : 'Converting'}: ${playback.reasons.join(', ')}.` : 'Playing the original file.'}</div>
              </div>
            )}
            {menu === 'speed' && (
              <div className="popover" role="menu">
                <button className="popover-back" onClick={() => setMenu('more')}><Icon name="back" size={16} /> Playback speed</button>
                {SPEEDS.map(option => (
                  <button key={option} role="menuitemradio" aria-checked={speed === option} onClick={() => changeSpeed(option)}>
                    {speed === option && <Icon name="check" size={16} />} {speedLabel(option)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {'pictureInPictureEnabled' in document && document.pictureInPictureEnabled && (
            <button className="icon-button" onClick={() => void (document.pictureInPictureElement ? document.exitPictureInPicture() : video.current?.requestPictureInPicture())} aria-label="Picture in picture"><Icon name="pip" size={22} /></button>
          )}
          <button className="icon-button" onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}><Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} size={22} /></button>
        </div>
      </div>

      {stats && <PlaybackStats itemId={id} video={video} hls={hls} playback={playback} onClose={() => setStats(false)} />}

      {inIntro && !menu && (
        <button className="skip-button" onClick={skipIntro}>Skip intro <Icon name="skip" size={16} /></button>
      )}
      {together && <TogetherPanel itemId={id} roomId={roomId} room={room} onStart={startRoom} onClose={() => setTogether(false)} />}

      {countdown !== null && next && (
        <div className="up-next">
          {next.poster && <img src={next.poster} alt="" />}
          <div>
            <div className="eyebrow">Up next in {countdown}s</div>
            <div className="player-title">{episodeCode(next)} · {next.title}</div>
            <div className="actions">
              <button className="primary" onClick={playNext}><Icon name="play" size={16} /> Play now</button>
              {inCredits ? (
                <button onClick={() => { setCountdown(null); setWatchingCredits(true); }}>Watch credits</button>
              ) : <button onClick={() => setCountdown(null)}>Cancel</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
