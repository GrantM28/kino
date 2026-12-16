/**
 * Family features: screen time and watch history.
 *
 * Every progress report from a player adds the wall-clock time since that
 * player's previous report (at most a minute, so a paused or abandoned player
 * adds nothing) to a per-day log for the profile and title. That log gives
 * each profile its history and stats, and lets an admin give a profile a daily
 * allowance and a bedtime, outside which nothing new plays and what's playing
 * stops.
 *
 * Days and bedtimes are in the server's time zone (TZ in the container).
 */
import type { Db } from './db.ts';

/** The longest gap between two progress reports that still counts as watching. */
const MAX_STEP_SECONDS = 60;

export interface ScreenTimeRules {
  /** Minutes a day, or null for no limit. */
  dailyMinutes: number | null;
  /** "HH:MM-HH:MM", when nothing plays (it may run past midnight), or null. */
  bedtime: string | null;
}

export interface ScreenTime extends ScreenTimeRules {
  usedMinutes: number;
  /** Minutes left today, or null with no daily limit. */
  remainingMinutes: number | null;
  /** Why nothing can play right now, or null when it can. */
  blocked: 'daily' | 'bedtime' | null;
  message: string | null;
}

export interface WatchStats {
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  /** The last 14 days, oldest first. */
  days: { day: string; seconds: number }[];
  /** The titles (shows, or movies) watched most in the last 30 days. */
  top: { id: number; title: string; kind: string; poster: string | null; seconds: number }[];
}

export const BEDTIME = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

/** The local calendar day of a time, as YYYY-MM-DD. */
export function dayOf(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Whether a local time falls inside a bedtime such as "20:30-07:00". */
export function inBedtime(bedtime: string | null, time: number): boolean {
  if (!bedtime || !BEDTIME.test(bedtime)) return false;
  const [start, end] = bedtime.split('-').map(part => {
    const [hours, minutes] = part.split(':').map(Number);
    return hours! * 60 + minutes!;
  }) as [number, number];
  const date = new Date(time);
  const now = date.getHours() * 60 + date.getMinutes();
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export class Family {
  /** When each player last reported, by profile and title. */
  private lastReport = new Map<string, number>();

  private db: Db;
  private now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Counts the time since this player's last report on this title as watched. */
  record(userId: number, itemId: number, playing: boolean): void {
    const key = `${userId}:${itemId}`;
    const now = this.now();
    const last = this.lastReport.get(key);
    this.lastReport.set(key, now);
    if (this.lastReport.size > 5000) this.lastReport.delete(this.lastReport.keys().next().value!);
    if (!playing || last === undefined) return;
    const seconds = Math.min(MAX_STEP_SECONDS, Math.round((now - last) / 1000));
    if (seconds <= 0) return;
    this.db.prepare(
      `INSERT INTO watch_log (user_id, item_id, day, seconds) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, item_id, day) DO UPDATE SET seconds = seconds + excluded.seconds`,
    ).run(userId, itemId, dayOf(now), seconds);
  }

  rules(userId: number): ScreenTimeRules {
    const row = this.db.prepare('SELECT is_admin, daily_minutes, bedtime FROM users WHERE id = ?').get(userId) as { is_admin: number; daily_minutes: number | null; bedtime: string | null } | undefined;
    if (!row || row.is_admin === 1) return { dailyMinutes: null, bedtime: null };
    return { dailyMinutes: row.daily_minutes, bedtime: row.bedtime };
  }

  /** How much a profile has watched today, and whether it may watch now. */
  screenTime(userId: number): ScreenTime {
    const rules = this.rules(userId);
    const now = this.now();
    const used = (this.db.prepare('SELECT COALESCE(SUM(seconds), 0) AS seconds FROM watch_log WHERE user_id = ? AND day = ?').get(userId, dayOf(now)) as { seconds: number }).seconds;
    const usedMinutes = Math.floor(used / 60);
    const remainingMinutes = rules.dailyMinutes === null ? null : Math.max(0, rules.dailyMinutes - usedMinutes);
    const blocked = inBedtime(rules.bedtime, now) ? 'bedtime' : remainingMinutes === 0 ? 'daily' : null;
    const message = blocked === 'bedtime' ? `It's bedtime. Watching starts again at ${rules.bedtime!.split('-')[1]}.` : blocked === 'daily' ? "That's all the watching for today." : null;
    return { ...rules, usedMinutes, remainingMinutes, blocked, message };
  }

  /** What a profile has watched, most recent first, as item ids with when. */
  history(userId: number, limit: number, before: number | null): { itemId: number; watchedAt: number; position: number; duration: number | null; watched: boolean }[] {
    return (this.db.prepare(
      `SELECT item_id, updated_at, position, duration, watched FROM progress WHERE user_id = ? AND updated_at < ? ORDER BY updated_at DESC LIMIT ?`,
    ).all(userId, before ?? Number.MAX_SAFE_INTEGER, limit) as { item_id: number; updated_at: number; position: number; duration: number | null; watched: number }[]).map(row => ({
      itemId: row.item_id, watchedAt: row.updated_at, position: row.position, duration: row.duration, watched: row.watched === 1,
    }));
  }

  stats(userId: number): WatchStats {
    const now = this.now();
    const daysAgo = (days: number) => dayOf(now - days * 86_400_000);
    const sum = (from: string) => (this.db.prepare('SELECT COALESCE(SUM(seconds), 0) AS seconds FROM watch_log WHERE user_id = ? AND day >= ?').get(userId, from) as { seconds: number }).seconds;
    const byDay = new Map((this.db.prepare('SELECT day, SUM(seconds) AS seconds FROM watch_log WHERE user_id = ? AND day >= ? GROUP BY day').all(userId, daysAgo(13)) as { day: string; seconds: number }[]).map(row => [row.day, row.seconds]));
    const days = Array.from({ length: 14 }, (_, index) => {
      const day = daysAgo(13 - index);
      return { day, seconds: byDay.get(day) ?? 0 };
    });
    // An episode counts toward its show.
    const top = this.db.prepare(
      `SELECT COALESCE(show.id, i.id) AS id, COALESCE(show.title, i.title) AS title, COALESCE(show.kind, i.kind) AS kind, COALESCE(show.poster, i.poster) AS poster, SUM(w.seconds) AS seconds
       FROM watch_log w JOIN items i ON i.id = w.item_id LEFT JOIN items show ON show.id = i.parent_id AND i.kind = 'episode'
       WHERE w.user_id = ? AND w.day >= ? GROUP BY 1 ORDER BY seconds DESC LIMIT 10`,
    ).all(userId, daysAgo(29)) as { id: number; title: string; kind: string; poster: string | null; seconds: number }[];
    for (const entry of top) entry.poster = entry.poster ? `/api/images/${encodeURIComponent(entry.poster)}` : null;
    return { todaySeconds: sum(daysAgo(0)), weekSeconds: sum(daysAgo(6)), monthSeconds: sum(daysAgo(29)), days, top };
  }
}
