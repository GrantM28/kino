/**
 * Routes for signing in and managing your own account: first-run setup,
 * sign-in with optional two-factor, sign-out, password changes, active
 * sessions, two-factor enrollment, and preferences.
 *
 * Sign-in is throttled per client address and per username, both counted on
 * failure only, so one attacker cannot lock everyone out and a distributed
 * guess against one account still stops. A password that checks out for an
 * account with two-factor yields a one-time ticket good for five minutes and
 * five code attempts, never a session.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  authenticate, checkPassword, createUser, getSettings, getTwoFactor, getUser, listSessions, passwordProblem, revokeSessionById,
  revokeSessions, saveSettings, saveTwoFactor, setPassword, type User, userCount, usernameProblem, endSession,
} from '../auth.ts';
import type { Context } from '../context.ts';
import { HttpError, readCookie, readJson, sendJson } from '../http.ts';
import { cleanPreferences, DEFAULT_PREFERENCES } from '../preferences.ts';
import { logEvent } from '../security.ts';
import { consumeRecoveryCode, generateRecoveryCodes, generateSecret, otpauthUri, verifyCode } from '../totp.ts';

const TICKET_TTL_MS = 5 * 60_000;
const TICKET_ATTEMPTS = 5;
// Two-factor secrets waiting for their first code, by user; never stored until confirmed.
const ENROLL_TTL_MS = 10 * 60_000;

export function accountRoutes(ctx: Context): void {
  const { router, db } = ctx;
  const enrolling = new Map<number, { secret: string; expiresAt: number }>();

  const preferencesFor = (userId: number) => cleanPreferences(getSettings(db, userId));
  const signedIn = (req: IncomingMessage, res: ServerResponse, user: User, status = 200) => {
    ctx.startSession(req, res, user);
    sendJson(res, status, { user, preferences: preferencesFor(user.id) });
  };

  router.add('GET', '/api/status', (req, res) => {
    const user = ctx.currentUser(req);
    sendJson(res, 200, {
      needsSetup: userCount(db) === 0,
      user,
      preferences: user ? preferencesFor(user.id) : DEFAULT_PREFERENCES,
      metadataEnabled: ctx.metadata.sources().length > 0,
      metadataSources: ctx.metadata.sources().map(source => source.label),
    });
  });

  router.add('POST', '/api/setup', async (req, res) => {
    const body = await readJson(req);
    const ip = ctx.ip(req);
    const blocked = ctx.loginByIp.blockedFor(ip);
    if (blocked) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(blocked / 60)} minutes.`);
    if (userCount(db) > 0 || !ctx.setupCode) throw new HttpError(409, 'Setup is already complete.');
    const code = typeof body.setupCode === 'string' ? body.setupCode.trim().toUpperCase() : '';
    if (code.length !== ctx.setupCode.length || !timingSafeEqual(Buffer.from(code), Buffer.from(ctx.setupCode))) {
      ctx.loginByIp.fail(ip);
      throw new HttpError(403, 'That setup code is wrong. It is printed in the Kino server log (docker logs kino).');
    }
    const problem = usernameProblem(body.username) ?? passwordProblem(body.password, body.username as string);
    if (problem) throw new HttpError(400, problem);
    const user = await createUser(db, body.username as string, body.password as string, true);
    ctx.setupCode = null;
    logEvent(db, 'setup', { userId: user.id, username: user.username, ip });
    signedIn(req, res, user, 201);
  });

  router.add('POST', '/api/login', async (req, res) => {
    const body = await readJson(req);
    const ip = ctx.ip(req);
    const username = typeof body.username === 'string' ? body.username.slice(0, 64) : '';
    const userKey = username.toLowerCase();
    const blocked = Math.max(ctx.loginByIp.blockedFor(ip), ctx.loginByUser.blockedFor(userKey));
    if (blocked) {
      logEvent(db, 'login_blocked', { username, ip });
      res.setHeader('Retry-After', String(blocked));
      throw new HttpError(429, `Too many failed sign-ins. Try again in ${Math.ceil(blocked / 60)} minutes.`);
    }
    const password = typeof body.password === 'string' && body.password.length <= 256 ? body.password : null;
    const user = username && password ? await authenticate(db, username, password) : null;
    if (!user) {
      ctx.loginByIp.fail(ip);
      ctx.loginByUser.fail(userKey);
      logEvent(db, 'login_failed', { username, ip });
      throw new HttpError(401, 'Wrong username or password.');
    }
    if (user.twoFactor) {
      const ticket = randomBytes(32).toString('base64url');
      for (const [key, pending] of ctx.pendingTwoFactor) if (pending.expiresAt < Date.now()) ctx.pendingTwoFactor.delete(key);
      ctx.pendingTwoFactor.set(ticket, { userId: user.id, ip, expiresAt: Date.now() + TICKET_TTL_MS, attempts: 0 });
      sendJson(res, 200, { twoFactorRequired: true, ticket });
      return;
    }
    ctx.loginByIp.clear(ip);
    ctx.loginByUser.clear(userKey);
    logEvent(db, 'login', { userId: user.id, username: user.username, ip });
    signedIn(req, res, user);
  });

  router.add('POST', '/api/login/two-factor', async (req, res) => {
    const body = await readJson(req);
    const ip = ctx.ip(req);
    const ticket = typeof body.ticket === 'string' ? body.ticket : '';
    const pending = ctx.pendingTwoFactor.get(ticket);
    if (!pending || pending.expiresAt < Date.now() || pending.ip !== ip) {
      ctx.pendingTwoFactor.delete(ticket);
      throw new HttpError(401, 'That sign-in expired. Enter your password again.');
    }
    const user = getUser(db, pending.userId);
    const state = getTwoFactor(db, pending.userId);
    if (!user || !state) throw new HttpError(401, 'That sign-in expired. Enter your password again.');
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const step = /^\d{6}$/.test(code.replace(/\s/g, '')) ? verifyCode(state.secret, code, state.lastStep) : null;
    const remaining = step === null && code.length >= 12 ? consumeRecoveryCode(state.recoveryHashes, code) : null;
    if (step === null && remaining === null) {
      pending.attempts++;
      if (pending.attempts >= TICKET_ATTEMPTS) ctx.pendingTwoFactor.delete(ticket);
      ctx.loginByIp.fail(ip);
      ctx.loginByUser.fail(user.username.toLowerCase());
      logEvent(db, 'two_factor_failed', { userId: user.id, username: user.username, ip });
      throw new HttpError(401, pending.attempts >= TICKET_ATTEMPTS ? 'Too many wrong codes. Enter your password again.' : 'That code is wrong or expired.');
    }
    ctx.pendingTwoFactor.delete(ticket);
    if (step !== null) saveTwoFactor(db, user.id, { ...state, lastStep: step });
    else {
      saveTwoFactor(db, user.id, { ...state, recoveryHashes: remaining! });
      logEvent(db, 'recovery_code_used', { userId: user.id, username: user.username, ip, detail: `${remaining!.length} left` });
    }
    ctx.loginByIp.clear(ip);
    ctx.loginByUser.clear(user.username.toLowerCase());
    logEvent(db, 'login', { userId: user.id, username: user.username, ip, detail: 'with two-factor' });
    signedIn(req, res, user);
  });

  router.add('POST', '/api/logout', (req, res) => {
    const user = ctx.currentUser(req);
    const token = readCookie(req, ctx.cookieName);
    endSession(db, token);
    if (user) logEvent(db, 'logout', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    // Signing out removes only this profile; anyone else remembered on the device stays.
    ctx.setDeviceCookies(res, null, ctx.deviceTokens(req).filter(other => other !== token));
    sendJson(res, 200, { ok: true });
  });

  // ---- Your account -----------------------------------------------------------

  router.add('PUT', '/api/account/password', async (req, res) => {
    const { user, tokenHash } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.currentPassword !== 'string' || !(await checkPassword(db, user.id, body.currentPassword))) {
      ctx.loginByUser.fail(user.username.toLowerCase());
      throw new HttpError(403, 'Your current password is wrong.');
    }
    const problem = passwordProblem(body.newPassword, user.username);
    if (problem) throw new HttpError(400, problem);
    await setPassword(db, user.id, body.newPassword as string, tokenHash);
    logEvent(db, 'password_changed', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/account/sessions', (req, res) => {
    const { user, tokenHash } = ctx.requireUser(req);
    sendJson(res, 200, listSessions(db, user.id, tokenHash));
  });

  router.add('DELETE', '/api/account/sessions/:id', (req, res, params) => {
    const { user } = ctx.requireUser(req);
    if (!revokeSessionById(db, user.id, params.id ?? '')) throw new HttpError(404, 'Session not found.');
    logEvent(db, 'sessions_revoked', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: 'one session' });
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/account/sessions/revoke-others', (req, res) => {
    const { user, tokenHash } = ctx.requireUser(req);
    const count = revokeSessions(db, user.id, tokenHash);
    logEvent(db, 'sessions_revoked', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `${count} other sessions` });
    sendJson(res, 200, { revoked: count });
  });

  router.add('POST', '/api/account/two-factor/start', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.password !== 'string' || !(await checkPassword(db, user.id, body.password))) throw new HttpError(403, 'Your password is wrong.');
    if (getTwoFactor(db, user.id)) throw new HttpError(409, 'Two-factor sign-in is already on.');
    const secret = generateSecret();
    enrolling.set(user.id, { secret, expiresAt: Date.now() + ENROLL_TTL_MS });
    sendJson(res, 200, { secret, uri: otpauthUri(secret, user.username) });
  });

  router.add('POST', '/api/account/two-factor/confirm', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    const pending = enrolling.get(user.id);
    if (!pending || pending.expiresAt < Date.now()) throw new HttpError(409, 'Setup timed out. Start again.');
    const step = typeof body.code === 'string' ? verifyCode(pending.secret, body.code, null) : null;
    if (step === null) throw new HttpError(400, "That code didn't match. Check the time on your phone and try the newest code.");
    enrolling.delete(user.id);
    const recovery = generateRecoveryCodes();
    saveTwoFactor(db, user.id, { secret: pending.secret, lastStep: step, recoveryHashes: recovery.hashes });
    logEvent(db, 'two_factor_enabled', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    sendJson(res, 200, { recoveryCodes: recovery.codes });
  });

  router.add('POST', '/api/account/two-factor/disable', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.password !== 'string' || !(await checkPassword(db, user.id, body.password))) throw new HttpError(403, 'Your password is wrong.');
    saveTwoFactor(db, user.id, null);
    logEvent(db, 'two_factor_disabled', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/account/two-factor/recovery-codes', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.password !== 'string' || !(await checkPassword(db, user.id, body.password))) throw new HttpError(403, 'Your password is wrong.');
    const state = getTwoFactor(db, user.id);
    if (!state) throw new HttpError(409, 'Two-factor sign-in is off.');
    const recovery = generateRecoveryCodes();
    saveTwoFactor(db, user.id, { ...state, recoveryHashes: recovery.hashes });
    sendJson(res, 200, { recoveryCodes: recovery.codes });
  });

  router.add('GET', '/api/account/preferences', (req, res) => {
    const { user } = ctx.requireUser(req);
    sendJson(res, 200, preferencesFor(user.id));
  });

  router.add('PUT', '/api/account/preferences', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req, 8 * 1024);
    const preferences = cleanPreferences(body, preferencesFor(user.id));
    saveSettings(db, user.id, { ...preferences });
    sendJson(res, 200, preferences);
  });
}
