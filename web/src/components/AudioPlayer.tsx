/**
 * Music and audiobook playback: one <audio> element for the whole app, so
 * listening carries on while you browse, and a bar along the bottom of every
 * page with the controls.
 *
 * Music plays a queue of tracks (an album, an artist, a shuffle), with
 * shuffle and repeat. An audiobook plays its files back to back as one
 * recording: the seek bar, chapters and saved place all run across the whole
 * book, and the place is saved as you listen so it picks up on any device.
 *
 * Phones' lock screens and headphone buttons drive it through the Media
 * Session API.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, type BookDetail, type Track } from '../api';
import { Link } from '../router';
import { Icon } from './Icon';

type Source =
  | { kind: 'music'; tracks: Track[]; index: number }
  | { kind: 'book'; book: BookDetail; file: number };

type Repeat = 'off' | 'all' | 'one';

interface Player {
  source: Source | null;
  playing: boolean;
  /** Seconds into the track, or into the whole book. */
  position: number;
  duration: number;
  rate: number;
  shuffle: boolean;
  repeat: Repeat;
  playTracks: (tracks: Track[], index?: number, options?: { shuffle?: boolean }) => void;
  playBook: (book: BookDetail, position?: number) => void;
  toggle: () => void;
  pause: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  jump: (index: number) => void;
  setRate: (rate: number) => void;
  setShuffle: (on: boolean) => void;
  cycleRepeat: () => void;
  stop: () => void;
  /** Adds tracks after the one playing (`next`) or at the end of the queue; starts them when nothing is playing. */
  enqueue: (tracks: Track[], next: boolean) => void;
  removeFromQueue: (index: number) => void;
  /** Pausing at a set time, or at the end of the chapter or track. */
  sleep: Sleep;
  setSleep: (sleep: Sleep) => void;
}

export type Sleep = { until: number } | 'end' | null;

const PlayerContext = createContext<Player | null>(null);

export function useAudioPlayer(): Player {
  const player = useContext(PlayerContext);
  if (!player) throw new Error('useAudioPlayer outside AudioPlayerProvider');
  return player;
}

const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SAVE_EVERY_MS = 15_000;

function shuffled<T>(list: T[]): T[] {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other]!, copy[index]!];
  }
  return copy;
}

/** Which of a book's files holds `position`, and where in it. */
function locate(book: BookDetail, position: number): { file: number; offset: number } {
  // The first file still running at `position`; a file of unknown length (no ffprobe) runs on and on.
  const file = Math.max(0, book.files.findIndex((entry, index) => entry.duration === null || position < entry.offset + entry.duration || index === book.files.length - 1));
  return { file, offset: Math.max(0, position - book.files[file]!.offset) };
}

export const clockTime = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};

/** What a profile was listening to, so a reload (or tomorrow) brings the player back, paused. */
type Saved = { kind: 'music'; tracks: Track[]; index: number; time: number } | { kind: 'book'; id: number };

export function AudioPlayerProvider({ userId, children }: { userId: number; children: ReactNode }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [fileDuration, setFileDuration] = useState(0);
  const [rate, setRateState] = useState(() => Number(localStorage.getItem('kino-audio-rate')) || 1);
  const [shuffle, setShuffleState] = useState(false);
  const [repeat, setRepeat] = useState<Repeat>('off');
  /** The queue in album order, to go back to when shuffle is turned off. */
  const unshuffled = useRef<Track[] | null>(null);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const lastSaved = useRef(0);

  const position = source?.kind === 'book' ? (source.book.files[source.file]?.offset ?? 0) + time : time;
  const duration = source?.kind === 'book' ? (source.book.duration ?? 0) : fileDuration || (source?.kind === 'music' ? (source.tracks[source.index]?.duration ?? 0) : 0);

  /** Points the element at a track or book file, starting `at` seconds in. */
  const load = useCallback((url: string, at: number, autoplay: boolean) => {
    const element = audio.current!;
    element.src = url;
    element.playbackRate = sourceRef.current?.kind === 'book' ? Number(localStorage.getItem('kino-audio-rate')) || 1 : 1;
    const start = () => {
      if (at > 0) element.currentTime = at;
      element.playbackRate = sourceRef.current?.kind === 'book' ? Number(localStorage.getItem('kino-audio-rate')) || 1 : 1;
    };
    element.addEventListener('loadedmetadata', start, { once: true });
    setTime(at);
    if (autoplay) void element.play().catch(() => setPlaying(false));
  }, []);

  const saveBook = useCallback((force = false) => {
    const current = sourceRef.current;
    const element = audio.current;
    if (current?.kind !== 'book' || !element) return;
    if (!force && Date.now() - lastSaved.current < SAVE_EVERY_MS) return;
    lastSaved.current = Date.now();
    const at = (current.book.files[current.file]?.offset ?? 0) + element.currentTime;
    void api.saveBookProgress(current.book.id, Math.round(at * 10) / 10).catch(() => {});
  }, []);

  const playTracks = useCallback((tracks: Track[], index = 0, options: { shuffle?: boolean } = {}) => {
    if (!tracks.length) return;
    saveBook(true);
    let queue = tracks;
    let start = index;
    unshuffled.current = null;
    if (options.shuffle) {
      unshuffled.current = tracks;
      queue = shuffled(tracks);
      start = 0;
    }
    setShuffleState(!!options.shuffle);
    const next: Source = { kind: 'music', tracks: queue, index: start };
    sourceRef.current = next;
    setSource(next);
    load(`/api/tracks/${queue[start]!.id}/stream`, 0, true);
  }, [load, saveBook]);

  const playBook = useCallback((book: BookDetail, at?: number) => {
    if (!book.files.length) return;
    saveBook(true);
    const resume = at ?? (book.progress && !book.progress.finished ? book.progress.position : 0);
    const { file, offset } = locate(book, resume);
    const next: Source = { kind: 'book', book, file };
    sourceRef.current = next;
    setSource(next);
    lastSaved.current = Date.now();
    load(`/api/book-files/${book.files[file]!.id}/stream`, offset, true);
  }, [load, saveBook]);

  const playIndex = useCallback((index: number, autoplay = true) => {
    const current = sourceRef.current;
    if (current?.kind !== 'music' || !current.tracks[index]) return;
    const next: Source = { ...current, index };
    sourceRef.current = next;
    setSource(next);
    load(`/api/tracks/${current.tracks[index]!.id}/stream`, 0, autoplay);
  }, [load]);

  const playFile = useCallback((file: number, at: number, autoplay = true) => {
    const current = sourceRef.current;
    if (current?.kind !== 'book' || !current.book.files[file]) return;
    const next: Source = { ...current, file };
    sourceRef.current = next;
    setSource(next);
    load(`/api/book-files/${current.book.files[file]!.id}/stream`, at, autoplay);
  }, [load]);

  const next = useCallback(() => {
    const current = sourceRef.current;
    if (current?.kind === 'music') {
      if (current.index + 1 < current.tracks.length) playIndex(current.index + 1);
      else if (repeatRef.current === 'all') playIndex(0);
      else {
        audio.current?.pause();
        playIndex(0, false);
      }
    } else if (current?.kind === 'book') {
      // Next chapter.
      const at = current.book.files[current.file]!.offset + (audio.current?.currentTime ?? 0);
      const chapter = current.book.chapters.find(entry => entry.start > at + 1);
      if (chapter) {
        const { file, offset } = locate(current.book, chapter.start);
        if (file === current.file && audio.current) audio.current.currentTime = offset;
        else playFile(file, offset, !audio.current?.paused);
      }
    }
  }, [playIndex, playFile]);

  const seek = useCallback((seconds: number) => {
    const current = sourceRef.current;
    const element = audio.current;
    if (!current || !element) return;
    if (current.kind === 'music') {
      element.currentTime = Math.max(0, Math.min(seconds, element.duration || seconds));
      setTime(element.currentTime);
      return;
    }
    const target = Math.max(0, Math.min(seconds, (current.book.duration ?? seconds) - 0.5));
    const { file, offset } = locate(current.book, target);
    if (file === current.file) {
      element.currentTime = offset;
      setTime(offset);
    } else playFile(file, offset, !element.paused);
    lastSaved.current = 0;
    window.setTimeout(() => saveBook(true), 300);
  }, [playFile, saveBook]);

  const previous = useCallback(() => {
    const current = sourceRef.current;
    const element = audio.current;
    if (!current || !element) return;
    if (current.kind === 'music') {
      // Back to the start of the track, unless it has only just begun.
      if (element.currentTime > 3 || current.index === 0) element.currentTime = 0;
      else playIndex(current.index - 1);
      return;
    }
    const at = current.book.files[current.file]!.offset + element.currentTime;
    const chapters = current.book.chapters.filter(entry => entry.start < at - 3);
    seek(chapters.at(-1)?.start ?? 0);
  }, [playIndex, seek]);

  const ended = useCallback(() => {
    const current = sourceRef.current;
    if (current?.kind === 'music' && sleepRef.current === 'end') {
      // The sleep timer said "end of track": stop here, ready to go on with the next one.
      setSleepState(null);
      if (current.index + 1 < current.tracks.length) playIndex(current.index + 1, false);
      return;
    }
    if (current?.kind === 'music') {
      if (repeatRef.current === 'one') {
        audio.current!.currentTime = 0;
        void audio.current!.play();
      } else next();
    } else if (current?.kind === 'book') {
      if (current.file + 1 < current.book.files.length) playFile(current.file + 1, 0);
      else void api.saveBookProgress(current.book.id, current.book.duration ?? 0, true).catch(() => {});
    }
  }, [next, playFile, playIndex]);

  const toggle = useCallback(() => {
    const element = audio.current;
    if (!element || !sourceRef.current) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  }, []);

  const pause = useCallback(() => audio.current?.pause(), []);

  const [sleep, setSleepState] = useState<Sleep>(null);
  const sleepRef = useRef(sleep);
  sleepRef.current = sleep;
  const setSleep = useCallback((value: Sleep) => setSleepState(value), []);
  // A timed sleep pauses when its time comes.
  useEffect(() => {
    if (!sleep || sleep === 'end') return;
    const timer = window.setInterval(() => {
      if (Date.now() < sleep.until) return;
      audio.current?.pause();
      setSleepState(null);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sleep]);
  /** For "end of chapter": the chapter that was playing when the timer was set. */
  const sleepChapterEnd = useRef<number | null>(null);
  useEffect(() => {
    const current = sourceRef.current;
    if (sleep !== 'end' || current?.kind !== 'book') {
      sleepChapterEnd.current = null;
      return;
    }
    const at = (current.book.files[current.file]?.offset ?? 0) + (audio.current?.currentTime ?? 0);
    sleepChapterEnd.current = current.book.chapters.find(chapter => chapter.start > at + 0.5)?.start ?? current.book.duration ?? null;
  }, [sleep]);

  const enqueue = useCallback((tracks: Track[], next: boolean) => {
    const current = sourceRef.current;
    if (!tracks.length) return;
    if (current?.kind !== 'music') return playTracks(tracks, 0);
    const queue = [...current.tracks];
    queue.splice(next ? current.index + 1 : queue.length, 0, ...tracks);
    if (unshuffled.current) unshuffled.current = [...unshuffled.current, ...tracks];
    const updated: Source = { ...current, tracks: queue };
    sourceRef.current = updated;
    setSource(updated);
  }, [playTracks]);

  const removeFromQueue = useCallback((index: number) => {
    const current = sourceRef.current;
    if (current?.kind !== 'music' || index === current.index || !current.tracks[index]) return;
    const removed = current.tracks[index]!;
    if (unshuffled.current) unshuffled.current = unshuffled.current.filter(track => track !== removed);
    const updated: Source = { ...current, tracks: current.tracks.filter((_, position) => position !== index), index: index < current.index ? current.index - 1 : current.index };
    sourceRef.current = updated;
    setSource(updated);
  }, []);

  const stop = useCallback(() => {
    saveBook(true);
    const element = audio.current;
    if (element) {
      element.pause();
      element.removeAttribute('src');
      element.load();
    }
    sourceRef.current = null;
    setSource(null);
    setPlaying(false);
  }, [saveBook]);

  const setRate = useCallback((value: number) => {
    localStorage.setItem('kino-audio-rate', String(value));
    setRateState(value);
    if (audio.current && sourceRef.current?.kind === 'book') audio.current.playbackRate = value;
  }, []);

  const setShuffle = useCallback((on: boolean) => {
    const current = sourceRef.current;
    setShuffleState(on);
    if (current?.kind !== 'music') return;
    const playingTrack = current.tracks[current.index]!;
    let tracks: Track[];
    if (on) {
      unshuffled.current = current.tracks;
      tracks = [playingTrack, ...shuffled(current.tracks.filter((_, index) => index !== current.index))];
    } else {
      tracks = unshuffled.current ?? current.tracks;
      unshuffled.current = null;
    }
    const nextSource: Source = { kind: 'music', tracks, index: Math.max(0, tracks.indexOf(playingTrack)) };
    sourceRef.current = nextSource;
    setSource(nextSource);
  }, []);

  const cycleRepeat = useCallback(() => setRepeat(value => (value === 'off' ? 'all' : value === 'all' ? 'one' : 'off')), []);

  const jump = useCallback((index: number) => {
    const current = sourceRef.current;
    if (current?.kind === 'music') playIndex(index);
    else if (current?.kind === 'book' && current.book.chapters[index]) {
      seek(current.book.chapters[index]!.start);
      if (audio.current?.paused) void audio.current.play().catch(() => {});
    }
  }, [playIndex, seek]);

  // Where you are in a book is kept when the page closes too.
  useEffect(() => {
    const leave = () => {
      const current = sourceRef.current;
      if (current?.kind !== 'book' || !audio.current) return;
      const at = (current.book.files[current.file]?.offset ?? 0) + audio.current.currentTime;
      void fetch(`/api/books/${current.book.id}/progress`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ position: Math.round(at * 10) / 10 }) }).catch(() => {});
    };
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);

  // Lock screen, notification and headphone controls.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    if (!source) {
      session.metadata = null;
      return;
    }
    const cover = source.kind === 'music' ? source.tracks[source.index]?.album.cover : source.book.cover;
    session.metadata = new MediaMetadata(
      source.kind === 'music'
        ? { title: source.tracks[source.index]?.title ?? '', artist: source.tracks[source.index]?.artist ?? '', album: source.tracks[source.index]?.album.title ?? '', artwork: cover ? [{ src: cover }] : [] }
        : { title: source.book.title, artist: source.book.author ?? '', album: source.book.narrator ? `Read by ${source.book.narrator}` : '', artwork: cover ? [{ src: cover }] : [] },
    );
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => void audio.current?.play()],
      ['pause', () => audio.current?.pause()],
      ['nexttrack', next],
      ['previoustrack', previous],
      ['seekbackward', details => seek(positionNow() - (details.seekOffset ?? (sourceRef.current?.kind === 'book' ? 30 : 10)))],
      ['seekforward', details => seek(positionNow() + (details.seekOffset ?? 30))],
      ['seekto', details => details.seekTime !== undefined && seek(details.seekTime)],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // Not every browser supports every action.
      }
    }
  }, [source, next, previous, seek]);

  const positionNow = () => {
    const current = sourceRef.current;
    const at = audio.current?.currentTime ?? 0;
    return current?.kind === 'book' ? (current.book.files[current.file]?.offset ?? 0) + at : at;
  };

  // Remember what's playing; bring it back paused after a reload.
  const storageKey = `kino-now-playing-${userId}`;
  useEffect(() => {
    let raw: Saved | null = null;
    try {
      raw = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Saved | null;
    } catch {
      raw = null;
    }
    if (raw?.kind === 'music' && raw.tracks?.[raw.index]) {
      const restored: Source = { kind: 'music', tracks: raw.tracks, index: raw.index };
      sourceRef.current = restored;
      setSource(restored);
      load(`/api/tracks/${raw.tracks[raw.index]!.id}/stream`, raw.time || 0, false);
    } else if (raw?.kind === 'book') {
      api.book(raw.id).then(book => {
        if (sourceRef.current || !book.files.length) return;
        const { file, offset } = locate(book, book.progress && !book.progress.finished ? book.progress.position : 0);
        const restored: Source = { kind: 'book', book, file };
        sourceRef.current = restored;
        setSource(restored);
        load(`/api/book-files/${book.files[file]!.id}/stream`, offset, false);
      }, () => localStorage.removeItem(storageKey));
    }
  }, [storageKey, load]);
  useEffect(() => {
    if (!source) return localStorage.removeItem(storageKey);
    const saved: Saved = source.kind === 'book' ? { kind: 'book', id: source.book.id } : { kind: 'music', tracks: source.tracks.slice(0, 500), index: Math.min(source.index, 499), time: 0 };
    localStorage.setItem(storageKey, JSON.stringify(saved));
  }, [source, storageKey]);
  // A track's place, now and then (a book's is saved on the server).
  useEffect(() => {
    if (source?.kind !== 'music' || !playing) return;
    const timer = window.setInterval(() => {
      const current = sourceRef.current;
      if (current?.kind !== 'music') return;
      localStorage.setItem(storageKey, JSON.stringify({ kind: 'music', tracks: current.tracks.slice(0, 500), index: Math.min(current.index, 499), time: audio.current?.currentTime ?? 0 } satisfies Saved));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [source, playing, storageKey]);

  const player = useMemo<Player>(
    () => ({ source, playing, position, duration, rate, shuffle, repeat, playTracks, playBook, toggle, pause, next, previous, seek, jump, setRate, setShuffle, cycleRepeat, stop, enqueue, removeFromQueue, sleep, setSleep }),
    [source, playing, position, duration, rate, shuffle, repeat, playTracks, playBook, toggle, pause, next, previous, seek, jump, setRate, setShuffle, cycleRepeat, stop, enqueue, removeFromQueue, sleep, setSleep],
  );

  return (
    <PlayerContext.Provider value={player}>
      {children}
      <audio
        ref={audio}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          saveBook(true);
        }}
        onTimeUpdate={event => {
          setTime(event.currentTarget.currentTime);
          saveBook();
          // "End of chapter" on the sleep timer.
          const current = sourceRef.current;
          const end = sleepChapterEnd.current;
          if (end !== null && current?.kind === 'book' && (current.book.files[current.file]?.offset ?? 0) + event.currentTarget.currentTime >= end - 0.3) {
            event.currentTarget.pause();
            sleepChapterEnd.current = null;
            setSleepState(null);
          }
        }}
        onLoadedMetadata={event => setFileDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onEnded={ended}
      />
    </PlayerContext.Provider>
  );
}

/** The bar along the bottom while something is playing. */
export function NowPlayingBar() {
  const player = useAudioPlayer();
  const [panel, setPanel] = useState(false);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('kino-audio-volume') ?? 1));
  const { source } = player;

  useEffect(() => {
    const element = document.querySelector<HTMLAudioElement>('audio');
    if (element) element.volume = volume;
    localStorage.setItem('kino-audio-volume', String(volume));
  }, [volume, source]);

  // Room for the bar at the bottom of every page.
  useEffect(() => {
    document.body.classList.toggle('has-now-playing', !!source);
    return () => document.body.classList.remove('has-now-playing');
  }, [source]);

  useEffect(() => setPanel(false), [source?.kind]);

  if (!source) return null;
  const book = source.kind === 'book' ? source.book : null;
  const track = source.kind === 'music' ? source.tracks[source.index]! : null;
  const cover = track ? track.album.cover : book!.cover;
  const chapterIndex = book ? book.chapters.reduce((found, chapter, index) => (chapter.start <= player.position + 0.5 ? index : found), -1) : -1;
  const chapter = book && chapterIndex >= 0 ? book.chapters[chapterIndex] : null;
  const percent = player.duration ? Math.min(100, (player.position / player.duration) * 100) : 0;

  return (
    <div className="now-playing" role="region" aria-label="Now playing">
      {panel && (
        <div className="now-playing-panel">
          <div className="panel-head">
            <strong>{book ? 'Chapters' : 'Up next'}</strong>
            <button className="icon-button" aria-label="Close" onClick={() => setPanel(false)}><Icon name="close" size={18} /></button>
          </div>
          <ol>
            {book
              ? book.chapters.map((entry, index) => (
                  <li key={index}>
                    <button className={index === chapterIndex ? 'current' : ''} onClick={() => player.jump(index)}>
                      <span>{entry.title}</span>
                      <span className="muted">{clockTime(entry.start)}</span>
                    </button>
                  </li>
                ))
              : source.kind === 'music' &&
                source.tracks.map((entry, index) => (
                  <li key={`${entry.id}-${index}`} className="queue-entry">
                    <button className={index === source.index ? 'current' : ''} onClick={() => player.jump(index)}>
                      <span>{entry.title}<small className="muted"> · {entry.artist}</small></span>
                      <span className="muted">{entry.duration ? clockTime(entry.duration) : ''}</span>
                    </button>
                    {index !== source.index && <button className="icon-button small remove" aria-label={`Remove ${entry.title} from the queue`} onClick={() => player.removeFromQueue(index)}><Icon name="close" size={14} /></button>}
                  </li>
                ))}
          </ol>
        </div>
      )}
      <div className="now-playing-progress" style={{ width: `${percent}%` }} />
      <div className="now-playing-info">
        {cover ? <img src={cover} alt="" /> : <div className="cover-placeholder"><Icon name={book ? 'book' : 'audio'} size={20} /></div>}
        <div className="text">
          <Link to={book ? `/book/${book.id}` : `/album/${track!.album.id}`} className="title">{book ? book.title : track!.title}</Link>
          <span className="muted">{book ? (chapter?.title ?? book.author ?? '') : `${track!.artist} · ${track!.album.title}`}</span>
        </div>
      </div>
      <div className="now-playing-controls">
        <div className="buttons">
          {book ? (
            <>
              <button className="icon-button" aria-label="Previous chapter" onClick={player.previous}><Icon name="previous" size={18} /></button>
              <button className="icon-button labelled" aria-label="Back 30 seconds" onClick={() => player.seek(player.position - 30)}><Icon name="rewind" size={18} /><small>30</small></button>
            </>
          ) : (
            <>
              <button className={player.shuffle ? 'icon-button on' : 'icon-button'} aria-label="Shuffle" aria-pressed={player.shuffle} onClick={() => player.setShuffle(!player.shuffle)}><Icon name="shuffle" size={17} /></button>
              <button className="icon-button" aria-label="Previous" onClick={player.previous}><Icon name="previous" size={18} /></button>
            </>
          )}
          <button className="play-button" aria-label={player.playing ? 'Pause' : 'Play'} onClick={player.toggle}><Icon name={player.playing ? 'pause' : 'play'} size={20} /></button>
          {book ? (
            <>
              <button className="icon-button labelled" aria-label="Forward 30 seconds" onClick={() => player.seek(player.position + 30)}><small>30</small><Icon name="skip" size={18} /></button>
              <button className="icon-button" aria-label="Next chapter" onClick={player.next} disabled={chapterIndex >= book.chapters.length - 1}><Icon name="next" size={18} /></button>
            </>
          ) : (
            <>
              <button className="icon-button" aria-label="Next" onClick={player.next}><Icon name="next" size={18} /></button>
              <button className={player.repeat !== 'off' ? 'icon-button on' : 'icon-button'} aria-label={`Repeat: ${player.repeat}`} onClick={player.cycleRepeat}>
                <Icon name="repeat" size={17} />{player.repeat === 'one' && <small className="repeat-one">1</small>}
              </button>
            </>
          )}
        </div>
        <div className="seek">
          <span className="muted small">{clockTime(player.position)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.floor(player.duration))}
            step={1}
            value={Math.floor(player.position)}
            onChange={event => player.seek(Number(event.target.value))}
            aria-label="Seek"
          />
          <span className="muted small">{book ? `-${clockTime(player.duration - player.position)}` : clockTime(player.duration)}</span>
        </div>
      </div>
      <div className="now-playing-extra">
        {book && (
          <select className="rate" value={player.rate} onChange={event => player.setRate(Number(event.target.value))} aria-label="Playback speed">
            {RATES.map(value => <option key={value} value={value}>{value}×</option>)}
          </select>
        )}
        <SleepMenu book={!!book} />
        {(book ? book.chapters.length > 1 : true) && (
          <button className={panel ? 'icon-button on' : 'icon-button'} aria-label={book ? 'Chapters' : 'Queue'} aria-expanded={panel} onClick={() => setPanel(!panel)}><Icon name="list" size={18} /></button>
        )}
        <input className="volume" type="range" min={0} max={1} step={0.05} value={volume} onChange={event => setVolume(Number(event.target.value))} aria-label="Volume" />
        <button className="icon-button" aria-label="Stop and close the player" onClick={player.stop}><Icon name="close" size={18} /></button>
      </div>
    </div>
  );
}

const SLEEP_MINUTES = [5, 15, 30, 45, 60, 90];

/** The sleep timer: pause after a while, or at the end of the chapter (or track). */
function SleepMenu({ book }: { book: boolean }) {
  const player = useAudioPlayer();
  const [, tick] = useState(0);
  const { sleep } = player;
  useEffect(() => {
    if (!sleep || sleep === 'end') return;
    const timer = window.setInterval(() => tick(value => value + 1), 15_000);
    return () => window.clearInterval(timer);
  }, [sleep]);
  const minutesLeft = sleep && sleep !== 'end' ? Math.max(1, Math.ceil((sleep.until - Date.now()) / 60_000)) : 0;
  const value = sleep === 'end' ? 'end' : sleep ? 'set' : '';
  return (
    <select
      className={sleep ? 'rate sleep on' : 'rate sleep'}
      value={value}
      aria-label="Sleep timer"
      title="Sleep timer"
      onChange={event => {
        const chosen = event.target.value;
        if (chosen === '') player.setSleep(null);
        else if (chosen === 'end') player.setSleep('end');
        else if (chosen !== 'set') player.setSleep({ until: Date.now() + Number(chosen) * 60_000 });
      }}
    >
      <option value="">{sleep ? 'Sleep: off' : '☾ Sleep'}</option>
      {sleep && sleep !== 'end' && <option value="set">☾ {minutesLeft} min</option>}
      {SLEEP_MINUTES.map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
      <option value="end">{book ? 'End of chapter' : 'End of track'}</option>
    </select>
  );
}
