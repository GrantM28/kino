/**
 * Profiles on a shared device: everyone who signed in on this browser, shown
 * as a "Who's watching?" picker that switches between them without
 * passwords.
 *
 * The device's profiles are the session tokens in its device cookie, so this
 * grants nothing that cookie did not already hold. A user can add a PIN:
 * switching away from their profile then locks their session on the server,
 * where it signs nobody in until the PIN unlocks it, so the token alone is no
 * use to the next person at the screen. Wrong PINs count against the client
 * address and the username like wrong passwords, and the fifth on one
 * session ends it, after which only the password brings the profile back.
 */
import type { IncomingMessage } from 'node:http';
import {
  checkPassword, checkPin, cleanAvatar, deviceSession, endSessionByHash, failPin, pinProblem, setAvatar, setPin, setSessionLocked,
  type User,
} from '../auth.ts';
import type { Context } from '../context.ts';
import { HttpError, readCookie, readJson, sendJson } from '../http.ts';
import { logEvent } from '../security.ts';

const PIN_ATTEMPTS = 5;

export function profileRoutes(ctx: Context): void {
  const { router, db } = ctx;

  /** This device's remembered sessions that are still valid, oldest first. */
  const remembered = (req: IncomingMessage) => {
    const active = readCookie(req, ctx.cookieName);
    return ctx.deviceTokens(req).flatMap(token => {
      const session = deviceSession(db, token);
      return session ? [{ ...session, token, active: token === active && !session.locked }] : [];
    });
  };

  const describe = (user: User, active: boolean) => ({ id: user.id, username: user.username, avatar: user.avatar, pin: user.pin, active });

  router.add('GET', '/api/profiles', (req, res) => {
    const sessions = remembered(req);
    const active = sessions.find(session => session.active);
    // Forget tokens that have expired or ended, so the cookie never outgrows the profiles it shows.
    ctx.setDeviceCookies(res, active?.token ?? null, sessions.map(session => session.token));
    sendJson(res, 200, sessions.map(session => describe(session.user, session.active)));
  });

  router.add('POST', '/api/profiles/switch', async (req, res) => {
    const body = await readJson(req);
    const ip = ctx.ip(req);
    const sessions = remembered(req);
    const target = sessions.find(session => session.user.id === body.userId);
    if (!target) throw new HttpError(404, 'That profile is no longer on this device. Sign in again.');
    const userKey = target.user.username.toLowerCase();
    if (target.user.pin && !target.active) {
      const blocked = Math.max(ctx.loginByIp.blockedFor(ip), ctx.loginByUser.blockedFor(userKey));
      if (blocked) {
        res.setHeader('Retry-After', String(blocked));
        throw new HttpError(429, `Too many wrong PINs. Try again in ${Math.ceil(blocked / 60)} minutes.`);
      }
      const pin = typeof body.pin === 'string' && body.pin.length <= 16 ? body.pin : '';
      if (!pin) throw new HttpError(401, 'Enter the PIN for this profile.');
      if (!(await checkPin(db, target.user.id, pin))) {
        ctx.loginByIp.fail(ip);
        ctx.loginByUser.fail(userKey);
        const failures = failPin(db, target.tokenHash);
        logEvent(db, 'pin_failed', { userId: target.user.id, username: target.user.username, ip });
        if (failures >= PIN_ATTEMPTS) {
          endSessionByHash(db, target.tokenHash);
          ctx.setDeviceCookies(res, sessions.find(session => session.active)?.token ?? null, sessions.filter(session => session !== target).map(session => session.token));
          throw new HttpError(401, 'Too many wrong PINs. Sign in with the password to use this profile again.');
        }
        throw new HttpError(401, "That PIN isn't right.");
      }
      ctx.loginByIp.clear(ip);
    }
    for (const session of sessions) {
      // Whoever had the screen is locked behind their PIN before the next person gets it.
      if (session !== target && session.user.pin && !session.locked) setSessionLocked(db, session.tokenHash, true);
    }
    setSessionLocked(db, target.tokenHash, false);
    if (!target.active) logEvent(db, 'profile_switched', { userId: target.user.id, username: target.user.username, ip });
    ctx.setDeviceCookies(res, target.token, sessions.map(session => session.token));
    sendJson(res, 200, { ok: true });
  });

  /** Leaves the current profile for the picker, locking it if it has a PIN. */
  router.add('POST', '/api/profiles/leave', (req, res) => {
    const sessions = remembered(req);
    const active = sessions.find(session => session.active);
    if (active?.user.pin) setSessionLocked(db, active.tokenHash, true);
    ctx.setDeviceCookies(res, null, sessions.map(session => session.token));
    sendJson(res, 200, { ok: true });
  });

  /** Removes a profile from this device, which signs it out here. Needs no PIN: it grants nothing. */
  router.add('DELETE', '/api/profiles/:id', (req, res, params) => {
    const sessions = remembered(req);
    const target = sessions.find(session => session.user.id === Number(params.id));
    if (!target) throw new HttpError(404, 'That profile is no longer on this device.');
    endSessionByHash(db, target.tokenHash);
    logEvent(db, 'logout', { userId: target.user.id, username: target.user.username, ip: ctx.ip(req), detail: 'removed from a device' });
    const rest = sessions.filter(session => session !== target);
    ctx.setDeviceCookies(res, rest.find(session => session.active)?.token ?? null, rest.map(session => session.token));
    sendJson(res, 200, { ok: true });
  });

  // ---- Your profile -----------------------------------------------------------

  router.add('PUT', '/api/account/avatar', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const avatar = cleanAvatar(await readJson(req));
    if (!avatar) throw new HttpError(400, 'Choose one of the offered colors and pictures.');
    setAvatar(db, user.id, avatar);
    sendJson(res, 200, { ...user, avatar });
  });

  router.add('PUT', '/api/account/pin', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.password !== 'string' || !(await checkPassword(db, user.id, body.password))) {
      ctx.loginByUser.fail(user.username.toLowerCase());
      throw new HttpError(403, 'Your password is wrong.');
    }
    const pin = body.pin === null ? null : body.pin;
    if (pin !== null) {
      const problem = pinProblem(pin);
      if (problem) throw new HttpError(400, problem);
    }
    await setPin(db, user.id, pin as string | null);
    logEvent(db, pin ? 'pin_set' : 'pin_removed', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    sendJson(res, 200, { ...user, pin: pin !== null });
  });
}
