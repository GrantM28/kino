/**
 * Accounts, passwords, sessions, and two-factor state.
 *
 * Passwords are hashed with scrypt (N=2^15, r=8, p=1, 64-byte key) and a
 * per-user salt; at most four hashes run at once so a burst of sign-ins cannot
 * exhaust CPU or memory. A session is a 256-bit random token held in an
 * HttpOnly, SameSite=Lax cookie; only its SHA-256 hash is stored, so the
 * database cannot be replayed as a login. Sessions end after
 * {@link IDLE_DAYS} days unused or {@link ABSOLUTE_DAYS} days after sign-in,
 * whichever comes first, and every session of a user ends when their
 * password changes.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';
import { Semaphore } from './security.ts';

const IDLE_DAYS = 30;
const ABSOLUTE_DAYS = 90;
const DAY_MS = 86_400_000;
const SCRYPT = { N: 32768, r: 8, p: 1 };
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const KEY_LENGTH = 64;
// Hashing is the most expensive thing an unauthenticated client can trigger.
const hashing = new Semaphore(4, 50);

export const SESSION_MAX_AGE_SECONDS = ABSOLUTE_DAYS * 86_400;

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
  twoFactor: boolean;
  /** Highest age rating this user may see (see `access.ts`), or null for no limit. */
  maxRating: string | null;
  /** Library ids this user may see, or null for all of them. */
  libraries: number[] | null;
}

export interface SessionInfo {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  is_admin: number;
  totp_secret: string | null;
  max_rating: string | null;
  library_access: string | null;
}

const USER_COLUMNS = 'id, username, password_hash, is_admin, totp_secret, max_rating, library_access';

function parseLibraries(json: string | null): number[] | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((id): id is number => Number.isSafeInteger(id) && id > 0) : null;
  } catch {
    // A damaged value must not widen access: no libraries rather than all.
    return [];
  }
}

const toUser = (row: UserRow): User => ({
  id: row.id,
  username: row.username,
  isAdmin: row.is_admin === 1,
  twoFactor: !!row.totp_secret,
  maxRating: row.is_admin === 1 ? null : row.max_rating,
  libraries: row.is_admin === 1 ? null : parseLibraries(row.library_access),
});
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function derive(password: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return hashing.run(
    () =>
      new Promise((resolve, reject) =>
        scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { ...params, maxmem: SCRYPT_MAXMEM }, (error, key) => (error ? reject(error) : resolve(key))),
      ),
  );
}

/** Hash format: `scrypt$N$r$p$salt$key`, so parameters can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  let params: { N: number; r: number; p: number } = SCRYPT;
  let salt: string | undefined;
  let key: string | undefined;
  if (parts.length === 6 && parts[0] === 'scrypt') {
    params = { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) };
    [salt, key] = [parts[4], parts[5]];
  } else if (parts.length === 3 && parts[0] === 'scrypt') {
    // Hashes from before parameters were recorded used Node's defaults.
    params = { N: 16384, r: 8, p: 1 };
    [salt, key] = [parts[1], parts[2]];
  }
  // Refuse parameters outside a sane range so a tampered hash cannot pin the CPU.
  if (!salt || !key || params.N > 2 ** 20 || params.r > 32 || params.p > 4 || ![params.N, params.r, params.p].every(Number.isInteger)) return false;
  const expected = Buffer.from(key, 'hex');
  const actual = await derive(password, Buffer.from(salt, 'hex'), params);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// A fixed hash to check against for unknown usernames, so response time does not reveal which exist.
const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${'0'.repeat(32)}$${'0'.repeat(128)}`;

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', '1234567890', '0123456789', '12345678910', 'qwertyuiop', 'iloveyou12', 'letmein123',
  'welcome123', 'admin12345', 'administrator', 'changeme123', 'kinokinokino', 'passw0rd123', 'football123', 'baseball123', 'qwerty12345', 'abc1234567',
]);

/** Returns why a password is unacceptable, or null. Length matters most; obvious choices are refused. */
export function passwordProblem(password: unknown, username?: string): string | null {
  if (typeof password !== 'string' || password.length < 10) return 'Use at least 10 characters for the password.';
  if (password.length > 256) return 'Passwords can be at most 256 characters.';
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(password) || /^(?:0123456789|1234567890|abcdefghij)/.test(lower)) return 'That password is too easy to guess.';
  if (username && lower.includes(username.toLowerCase())) return "The password can't contain the username.";
  return null;
}

export function usernameProblem(username: unknown): string | null {
  return typeof username === 'string' && /^[\w.-]{1,32}$/.test(username) ? null : 'Usernames are 1–32 letters, digits, dots, dashes or underscores.';
}

export function userCount(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

export function adminCount(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get() as { n: number }).n;
}

export async function createUser(db: Db, username: string, password: string, isAdmin: boolean): Promise<User> {
  const hash = await hashPassword(password);
  const now = Date.now();
  const result = db.prepare('INSERT INTO users (username, password_hash, is_admin, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?)').run(username, hash, isAdmin ? 1 : 0, now, now);
  return { id: Number(result.lastInsertRowid), username, isAdmin, twoFactor: false, maxRating: null, libraries: null };
}

export function getUser(db: Db, id: number): User | null {
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function listUsers(db: Db): User[] {
  return (db.prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY username`).all() as unknown as UserRow[]).map(toUser);
}

export function deleteUser(db: Db, id: number): void {
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

/** Sets what a non-admin user may see; values are validated by the caller. */
export function setRestrictions(db: Db, id: number, maxRating: string | null, libraries: number[] | null): void {
  db.prepare('UPDATE users SET max_rating = ?, library_access = ? WHERE id = ?').run(maxRating, libraries ? JSON.stringify(libraries) : null, id);
}

export function setAdmin(db: Db, id: number, isAdmin: boolean): void {
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
}

/** Checks a username and password; returns the user, or null for any mismatch. */
export async function authenticate(db: Db, username: string, password: string): Promise<User | null> {
  const row = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE username = ?`).get(username) as UserRow | undefined;
  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  return row && ok ? toUser(row) : null;
}

export async function checkPassword(db: Db, userId: number, password: string): Promise<boolean> {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
  return !!row && (await verifyPassword(password, row.password_hash));
}

/** Sets a new password and ends every session of the user except `keepTokenHash`. */
export async function setPassword(db: Db, userId: number, password: string, keepTokenHash: string | null): Promise<void> {
  const hash = await hashPassword(password);
  db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(hash, Date.now(), userId);
  revokeSessions(db, userId, keepTokenHash);
}

// ---- Sessions ---------------------------------------------------------------

export function createSession(db: Db, userId: number, meta: { ip: string | null; userAgent: string | null }): string {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    hashToken(token), userId, now + IDLE_DAYS * DAY_MS, now, now, meta.ip, meta.userAgent?.slice(0, 300) ?? null,
  );
  return token;
}

/** The user a session token belongs to, refreshing its idle expiry (at most once a minute, to spare writes). */
export function sessionUser(db: Db, token: string | undefined): User | null {
  if (!token || token.length > 100) return null;
  const now = Date.now();
  const tokenHash = hashToken(token);
  const row = db
    .prepare(`SELECT u.id, u.username, u.password_hash, u.is_admin, u.totp_secret, u.max_rating, u.library_access, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
              WHERE s.token_hash = ? AND s.expires_at > ? AND s.created_at > ?`)
    .get(tokenHash, now, now - ABSOLUTE_DAYS * DAY_MS) as (UserRow & { last_seen_at: number }) | undefined;
  if (!row) return null;
  if (now - row.last_seen_at > 60_000) db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?').run(now + IDLE_DAYS * DAY_MS, now, tokenHash);
  return toUser(row);
}

export function endSession(db: Db, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/** Ends all of a user's sessions, optionally keeping one. Returns how many ended. */
export function revokeSessions(db: Db, userId: number, keepTokenHash: string | null = null): number {
  return Number(db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepTokenHash ?? '').changes);
}

/** Session ids shown to users are a prefix of the stored hash: enough to pick one, useless as a credential. */
export function listSessions(db: Db, userId: number, currentTokenHash: string | null): SessionInfo[] {
  const rows = db.prepare('SELECT token_hash, created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC').all(userId, Date.now()) as {
    token_hash: string; created_at: number; last_seen_at: number; ip: string | null; user_agent: string | null;
  }[];
  return rows.map(row => ({
    id: row.token_hash.slice(0, 16),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    ip: row.ip,
    userAgent: row.user_agent,
    current: row.token_hash === currentTokenHash,
  }));
}

export function revokeSessionById(db: Db, userId: number, id: string): boolean {
  if (!/^[0-9a-f]{16}$/.test(id)) return false;
  return Number(db.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ?').run(userId, id).changes) > 0;
}

export function pruneSessions(db: Db): void {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR created_at <= ?').run(now, now - ABSOLUTE_DAYS * DAY_MS);
}

// ---- Two-factor state -------------------------------------------------------

export interface TwoFactorState {
  secret: string;
  lastStep: number | null;
  recoveryHashes: string[];
}

export function getTwoFactor(db: Db, userId: number): TwoFactorState | null {
  const row = db.prepare('SELECT totp_secret, totp_last_step, recovery_codes FROM users WHERE id = ?').get(userId) as
    { totp_secret: string | null; totp_last_step: number | null; recovery_codes: string | null } | undefined;
  if (!row?.totp_secret) return null;
  return { secret: row.totp_secret, lastStep: row.totp_last_step, recoveryHashes: row.recovery_codes ? (JSON.parse(row.recovery_codes) as string[]) : [] };
}

export function saveTwoFactor(db: Db, userId: number, state: TwoFactorState | null): void {
  db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = ?, recovery_codes = ? WHERE id = ?').run(
    state?.secret ?? null, state?.lastStep ?? null, state ? JSON.stringify(state.recoveryHashes) : null, userId,
  );
}

// ---- Per-user preferences ---------------------------------------------------

export function getSettings(db: Db, userId: number): Record<string, unknown> {
  const row = db.prepare('SELECT settings FROM users WHERE id = ?').get(userId) as { settings: string } | undefined;
  try {
    return row ? (JSON.parse(row.settings) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function saveSettings(db: Db, userId: number, settings: Record<string, unknown>): void {
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(settings), userId);
}
