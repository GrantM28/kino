/**
 * Who is watching right now, player by player, for the dashboard's Now playing.
 *
 * Each open player reports in every few seconds when it saves its place. The
 * report says where it is and whether it is paused. The reply carries
 * anything an admin asked of that player: stop playing, or show a message.
 * A player that stops reporting drops off the list. Nothing here is stored:
 * it lives in memory, and a restart starts the list afresh.
 */

/** A player that hasn't reported for this long has closed (it reports every 10 s, paused or not). */
export const GONE_AFTER_MS = 45_000;
const MESSAGE_LENGTH = 300;

export type ViewerCommand = { kind: 'stop' | 'message'; text: string; from: string };

export interface Viewer {
  /** Random per open player; one person can watch on two devices. */
  player: string;
  userId: number;
  username: string;
  itemId: number;
  position: number;
  duration: number | null;
  paused: boolean;
  /** "Firefox on Windows", "Kino for Android TV" and so on, from the user agent. */
  client: string;
  address: string;
  /** The conversion session it plays, if any, so a stop can end that stream at once. Never sent to the dashboard. */
  stream: string | null;
  startedAt: number;
  lastSeen: number;
}

/** A readable name for the app or browser a user agent describes. */
export function describeClient(userAgent: string | undefined): string {
  const agent = userAgent ?? '';
  if (/KinoTV\//.test(agent)) return 'Kino for Android TV';
  // The TV app: "KinoApp/0.9.2 (Fire TV)".
  const app = /KinoApp\/[\w.-]+ \(([\w ]{2,30})\)/.exec(agent);
  if (app) return `Kino for ${app[1]}`;
  const browser = /Edg\//.test(agent) ? 'Edge'
    : /OPR\//.test(agent) ? 'Opera'
    : /Firefox\//.test(agent) ? 'Firefox'
    : /SamsungBrowser\//.test(agent) ? 'Samsung Internet'
    : /Chrome\//.test(agent) ? 'Chrome'
    : /Safari\//.test(agent) ? 'Safari'
    : 'A browser';
  const system = /Android TV|GoogleTV|AFT[A-Z]|BRAVIA|SMART-TV|Tizen|Web0S|webOS/i.test(agent) ? 'a TV'
    : /iPhone/.test(agent) ? 'iPhone'
    : /iPad/.test(agent) ? 'iPad'
    : /Android/.test(agent) ? 'Android'
    : /Windows/.test(agent) ? 'Windows'
    : /Mac OS X|Macintosh/.test(agent) ? 'macOS'
    : /CrOS/.test(agent) ? 'ChromeOS'
    : /Linux/.test(agent) ? 'Linux'
    : null;
  return system ? `${browser} on ${system}` : browser;
}

/** A player id as the client sent it, or null if it isn't one. */
export function playerId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : null;
}

/** A conversion session id as the client sent it, or null. */
export function streamId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{16,64}$/.test(value) ? value : null;
}

export class Viewers {
  private viewers = new Map<string, Viewer>();
  private commands = new Map<string, ViewerCommand>();

  /** Records a player's report and hands back anything waiting for it. */
  report(report: Omit<Viewer, 'startedAt' | 'lastSeen'>, now = Date.now()): ViewerCommand | null {
    const previous = this.viewers.get(report.player);
    // A player id belongs to whoever first used it; another account reporting it is ignored.
    if (previous && previous.userId !== report.userId) return null;
    const startedAt = previous && previous.itemId === report.itemId ? previous.startedAt : now;
    this.viewers.set(report.player, { ...report, startedAt, lastSeen: now });
    const command = this.commands.get(report.player) ?? null;
    this.commands.delete(report.player);
    if (command?.kind === 'stop') this.viewers.delete(report.player);
    return command;
  }

  /** Everyone watching now, longest-running first. */
  active(now = Date.now()): Viewer[] {
    for (const [player, viewer] of this.viewers) {
      if (now - viewer.lastSeen > GONE_AFTER_MS) {
        this.viewers.delete(player);
        this.commands.delete(player);
      }
    }
    return [...this.viewers.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  /** A player reached the end: it leaves the list, and anything waiting for it is dropped. */
  leave(player: string): void {
    this.viewers.delete(player);
    this.commands.delete(player);
  }

  get(player: string): Viewer | null {
    return this.viewers.get(player) ?? null;
  }

  /** Queues a command for a player's next report; false if that player isn't watching. */
  send(player: string, command: ViewerCommand, now = Date.now()): boolean {
    const viewer = this.viewers.get(player);
    if (!viewer || now - viewer.lastSeen > GONE_AFTER_MS) return false;
    const text = command.text.trim().slice(0, MESSAGE_LENGTH);
    // A stop outranks a message waiting beside it.
    if (command.kind === 'message' && this.commands.get(player)?.kind === 'stop') return true;
    this.commands.set(player, { ...command, text });
    return true;
  }

  /** Whether a stop is waiting for this player. */
  stopping(player: string): boolean {
    return this.commands.get(player)?.kind === 'stop';
  }
}
