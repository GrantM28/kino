/**
 * Cross-cutting request security: response headers, client addressing behind
 * a proxy, rate limiting, a cap on concurrent password hashing, and the
 * audit log of security events.
 *
 * Threat model and rationale: see SECURITY.md at the repository root.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import type { Db } from './db.ts';

/** Sets the headers every response carries. HSTS only when the deployment says it is served over HTTPS. */
export function securityHeaders(res: ServerResponse, https: boolean): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; " +
      "connect-src 'self'; font-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

/**
 * The client's address. Forwarded headers are spoofable by anyone who can reach
 * the server directly, so they are read only when `TRUST_PROXY` says a proxy
 * (such as Cloudflare Tunnel or a reverse proxy) is in front and sets them.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const socketIp = req.socket.remoteAddress ?? 'unknown';
  if (!trustProxy) return socketIp;
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && isIP(cf.trim())) return cf.trim();
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && isIP(realIp.trim())) return realIp.trim();
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first && isIP(first) ? first : socketIp;
}

/**
 * Counts failures per key inside a fixed window. A key at its limit is
 * refused until the window ends; success clears it. Memory is bounded by
 * pruning expired keys and refusing new keys past {@link maxKeys}.
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private limit: number;
  private windowMs: number;
  private maxKeys: number;

  constructor(limit: number, windowMs: number, maxKeys = 10_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  /** Seconds until `key` may try again, or 0 when it is not blocked. */
  blockedFor(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) return 0;
    return entry.count >= this.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
  }

  fail(key: string, now = Date.now()): void {
    const entry = this.hits.get(key);
    if (entry && entry.resetAt > now) {
      entry.count++;
      return;
    }
    if (this.hits.size >= this.maxKeys) this.prune(now);
    this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  private prune(now: number): void {
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
    // Still full of live keys: drop the oldest rather than grow without bound.
    while (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
  }
}

/** Limits how many expensive operations (password hashes) run at once, queueing the rest. */
export class Semaphore {
  private available: number;
  private waiting: (() => void)[] = [];
  private maxQueue: number;

  constructor(concurrency: number, maxQueue = 100) {
    this.available = concurrency;
    this.maxQueue = maxQueue;
  }

  /** Runs `task` when a slot is free; throws when the queue is already full. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.available === 0) {
      if (this.waiting.length >= this.maxQueue) throw new Error('busy');
      await new Promise<void>(resolve => this.waiting.push(resolve));
    } else {
      this.available--;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.available++;
    }
  }
}

export type SecurityEventType =
  | 'setup' | 'metadata_edited' | 'login' | 'login_failed' | 'login_blocked' | 'logout' | 'two_factor_failed' | 'two_factor_enabled' | 'two_factor_disabled'
  | 'recovery_code_used' | 'password_changed' | 'password_reset' | 'user_created' | 'user_deleted' | 'user_role_changed'
  | 'sessions_revoked' | 'library_added' | 'library_removed' | 'user_access_changed'
  | 'profile_switched' | 'pin_failed' | 'pin_set' | 'pin_removed' | 'settings_changed' | 'playback_stopped' | 'playback_messaged'
  | 'backup_downloaded' | 'backup_restore_staged' | 'server_restarted';

export interface SecurityEvent {
  id: number;
  at: number;
  type: SecurityEventType;
  userId: number | null;
  username: string | null;
  ip: string | null;
  detail: string | null;
}

const EVENT_RETENTION_MS = 180 * 86_400_000;

export function logEvent(db: Db, type: SecurityEventType, fields: { userId?: number | null; username?: string | null; ip?: string | null; detail?: string | null } = {}): void {
  db.prepare('INSERT INTO events (at, type, user_id, username, ip, detail) VALUES (?, ?, ?, ?, ?, ?)').run(
    Date.now(), type, fields.userId ?? null, fields.username?.slice(0, 64) ?? null, fields.ip ?? null, fields.detail?.slice(0, 500) ?? null,
  );
}

export function listEvents(db: Db, limit = 200): SecurityEvent[] {
  return (db.prepare('SELECT id, at, type, user_id, username, ip, detail FROM events ORDER BY id DESC LIMIT ?').all(limit) as {
    id: number; at: number; type: SecurityEventType; user_id: number | null; username: string | null; ip: string | null; detail: string | null;
  }[]).map(row => ({ id: row.id, at: row.at, type: row.type, userId: row.user_id, username: row.username, ip: row.ip, detail: row.detail }));
}

export function pruneEvents(db: Db): void {
  db.prepare('DELETE FROM events WHERE at < ?').run(Date.now() - EVENT_RETENTION_MS);
}
