/**
 * Shared state and request helpers for the route modules: the database,
 * services, rate limiters, and the authentication checks every route starts
 * with.
 *
 * Authorization is always decided here, never in the browser: each handler
 * begins with {@link Context.requireUser} or {@link Context.requireAdmin}, and
 * the only routes without one are sign-in, first-run setup, and status.
 */
import { randomInt } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createSession, deviceSession, endSessionByHash, getUser, hashToken, SESSION_MAX_AGE_SECONDS, sessionUser, type User, userCount } from './auth.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { cookieHeader, HttpError, readCookie, type Router } from './http.ts';
import type { LibraryManager } from './libraries.ts';
import type { MetadataService } from './metadata.ts';
import { Charts } from './discover.ts';
import type { OpenSubtitles } from './opensubtitles.ts';
import type { ServerSettings } from './settings.ts';
import { clientIp, RateLimiter } from './security.ts';
import type { KeyframeIndex } from './keyframes.ts';
import type { MarkerService } from './markers.ts';
import type { Transcoder } from './transcode.ts';
import type { TrickplayService } from './trickplay.ts';
import { Viewers } from './viewers.ts';
import { Family } from './family.ts';
import { PushService } from './push.ts';
import { getItem } from './catalog.ts';
import { canUseLiveTv } from './live.ts';

export interface PendingTwoFactor {
  userId: number;
  ip: string;
  expiresAt: number;
  attempts: number;
}

export interface Context {
  db: Db;
  config: Config;
  router: Router;
  libraries: LibraryManager;
  metadata: MetadataService;
  transcoder: Transcoder;
  trickplay: TrickplayService;
  keyframes: KeyframeIndex;
  markers: MarkerService;
  /** Online rankings (trending, popular, top rated) for the library Discover tabs. */
  charts: Charts;
  /** Who is watching right now, and what an admin asked of their players. */
  viewers: Viewers;
  /** Screen time and watch history. */
  family: Family;
  /** Push notifications to the installed web app. */
  push: PushService;
  /** Settings an admin changes in the web app, such as API keys. */
  settings: ServerSettings;
  openSubtitles: OpenSubtitles;
  /** Failed sign-ins per client address, and per username across all addresses. */
  loginByIp: RateLimiter;
  loginByUser: RateLimiter;
  /** Sign-ins that passed the password and still owe a two-factor code, by one-time ticket. */
  pendingTwoFactor: Map<string, PendingTwoFactor>;
  /** The one-time code printed to the server log that first-run setup requires; null once an admin exists. */
  setupCode: string | null;
  cookieName: string;
  /** The cookie listing every session token remembered on this device, active or not, separated by dots. */
  deviceCookieName: string;
  ip(req: IncomingMessage): string;
  requireUser(req: IncomingMessage): { user: User; tokenHash: string };
  requireAdmin(req: IncomingMessage): { user: User; tokenHash: string };
  currentUser(req: IncomingMessage): User | null;
  /** Signs `user` in on this device: a new active session that joins the device's profiles, replacing any older one of theirs. */
  startSession(req: IncomingMessage, res: ServerResponse, user: User): void;
  clearSessionCookie(res: ServerResponse): void;
  /** The tokens remembered on this device. */
  deviceTokens(req: IncomingMessage): string[];
  /** Sets the active session (or none) and the device's remembered tokens in one response. */
  setDeviceCookies(res: ServerResponse, active: string | null, tokens: string[]): void;
  idParam(value: string | undefined): number;
}

/** A setup code like `4KQ7-XM2P-9HRT`: easy to type from a log, 60 bits of entropy. */
export function newSetupCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  // randomInt draws without modulo bias whatever the alphabet's length.
  const chars = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/** The most profiles one device remembers; signing in another forgets the oldest. */
export const MAX_DEVICE_PROFILES = 8;

export function createContext(parts: Pick<Context, 'db' | 'config' | 'router' | 'libraries' | 'metadata' | 'transcoder' | 'trickplay' | 'keyframes' | 'markers' | 'settings' | 'openSubtitles'>): Context {
  const { db, config } = parts;
  // The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only, and for path /.
  const cookieName = config.https ? '__Host-kino_session' : 'kino_session';
  const deviceCookieName = config.https ? '__Host-kino_device' : 'kino_device';

  const context: Context = {
    ...parts,
    charts: new Charts(parts.metadata),
    viewers: new Viewers(),
    family: new Family(parts.db),
    push: new PushService(db, (userId, itemId) => {
      const user = getUser(db, userId);
      return !!user && (itemId === null ? canUseLiveTv(user) : !!getItem(db, user, itemId));
    }),
    loginByIp: new RateLimiter(10, 15 * 60_000),
    loginByUser: new RateLimiter(20, 15 * 60_000),
    pendingTwoFactor: new Map(),
    setupCode: userCount(db) === 0 ? newSetupCode() : null,
    cookieName,
    deviceCookieName,
    ip: req => clientIp(req, config.trustProxy),
    currentUser: req => sessionUser(db, readCookie(req, cookieName)),
    requireUser(req) {
      const token = readCookie(req, cookieName);
      const user = sessionUser(db, token);
      if (!user || !token) throw new HttpError(401, 'Please sign in.');
      return { user, tokenHash: hashToken(token) };
    },
    requireAdmin(req) {
      const session = context.requireUser(req);
      if (!session.user.isAdmin) throw new HttpError(403, 'Only an admin can do that.');
      return session;
    },
    startSession(req, res, user) {
      const token = createSession(db, user.id, { ip: context.ip(req), userAgent: req.headers['user-agent'] ?? null });
      const kept: string[] = [];
      for (const existing of context.deviceTokens(req)) {
        const session = deviceSession(db, existing);
        // One profile per person per device: their older session here ends rather than piling up.
        if (session?.user.id === user.id) endSessionByHash(db, session.tokenHash);
        else if (session) kept.push(existing);
      }
      context.setDeviceCookies(res, token, [...kept.slice(-(MAX_DEVICE_PROFILES - 1)), token]);
    },
    clearSessionCookie(res) {
      res.setHeader('Set-Cookie', cookieHeader(cookieName, '', 0, config.https));
    },
    deviceTokens(req) {
      const tokens = (readCookie(req, deviceCookieName) ?? '').split('.').filter(token => /^[\w-]{20,100}$/.test(token));
      // A browser that signed in before profiles existed has only the session cookie.
      const active = readCookie(req, cookieName);
      if (active && !tokens.includes(active)) tokens.push(active);
      return [...new Set(tokens)].slice(-MAX_DEVICE_PROFILES);
    },
    setDeviceCookies(res, active, tokens) {
      res.setHeader('Set-Cookie', [
        cookieHeader(cookieName, active ?? '', active ? SESSION_MAX_AGE_SECONDS : 0, config.https),
        cookieHeader(deviceCookieName, tokens.join('.'), tokens.length ? SESSION_MAX_AGE_SECONDS : 0, config.https),
      ]);
    },
    idParam(value) {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, 'Not found.');
      return id;
    },
  };
  return context;
}
