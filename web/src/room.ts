/**
 * Following a watch-together room: its shared clock, who is in it and what
 * they said, kept current over Server-Sent Events. The browser reconnects a
 * dropped stream by itself, and each reconnect starts with a full snapshot.
 */
import { useEffect, useState } from 'react';
import type { RoomMessage, RoomState, RoomViewer } from './api';

export interface RoomView {
  /** Null until the first snapshot arrives. */
  state: RoomState | null;
  viewers: RoomViewer[];
  messages: RoomMessage[];
  /** This viewer's user id. */
  you: number | null;
  /** Server clock minus this browser's, in ms, so positions line up across devices. */
  offset: number;
  connected: boolean;
  /** Set once the room has ended or turned this viewer away. */
  ended: string;
}

/** A room id as the server makes them: 16 random bytes in base64url. */
const ROOM_ID = /^[\w-]{22}$/;

/** The room named in the address, if it is shaped like one; anything else is ignored, never put in a request. */
export function roomFromLocation(): string | null {
  const value = new URLSearchParams(location.search).get('room');
  return value && ROOM_ID.test(value) ? value : null;
}

const EMPTY: RoomView = { state: null, viewers: [], messages: [], you: null, offset: 0, connected: false, ended: '' };

/** Where the room's video is right now, in seconds. */
export function roomPosition(room: RoomView): number {
  const state = room.state;
  if (!state) return 0;
  return state.playing ? state.position + Math.max(0, Date.now() + room.offset - state.at) / 1000 : state.position;
}

export function useRoom(id: string | null): RoomView {
  const [view, setView] = useState<RoomView>(EMPTY);
  useEffect(() => {
    if (!id || !ROOM_ID.test(id)) return;
    setView(EMPTY);
    const source = new EventSource(`/api/rooms/${encodeURIComponent(id)}/events`);
    const on = <T,>(event: string, handle: (data: T) => void) =>
      source.addEventListener(event, message => {
        try {
          handle(JSON.parse((message as MessageEvent<string>).data) as T);
        } catch {
          // A malformed event is skipped; the next snapshot corrects anything missed.
        }
      });
    on<{ you: number; state: RoomState; viewers: RoomViewer[]; messages: RoomMessage[]; now: number }>('hello', data =>
      setView({ state: data.state, viewers: data.viewers, messages: data.messages, you: data.you, offset: data.now - Date.now(), connected: true, ended: '' }),
    );
    on<RoomState>('state', state => setView(current => ({ ...current, state })));
    on<RoomViewer[]>('viewers', viewers => setView(current => ({ ...current, viewers })));
    on<RoomMessage>('message', message => setView(current => ({ ...current, messages: [...current.messages, message].slice(-50) })));
    on<{ reason: string }>('gone', data => {
      source.close();
      setView(current => ({ ...current, connected: false, ended: data.reason }));
    });
    source.onopen = () => setView(current => ({ ...current, connected: true }));
    source.onerror = () => {
      // A refused stream (the room is gone, or not for this viewer) is not retried by the browser.
      if (source.readyState === EventSource.CLOSED) setView(current => ({ ...current, connected: false, ended: current.ended || 'This room has ended or isn\'t available to you.' }));
      else setView(current => ({ ...current, connected: false }));
    };
    return () => source.close();
  }, [id]);
  return view;
}
