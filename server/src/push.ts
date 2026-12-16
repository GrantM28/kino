/**
 * Push notifications to the installed web app, when a recording finishes or
 * a new episode arrives of a show someone is watching.
 *
 * This is the Web Push standard, sent straight from Kino with no third-party
 * library: a VAPID key pair (made once, kept in the database) signs each
 * request (RFC 8292), and each message is encrypted for the browser that asked
 * for it (RFC 8291, aes128gcm) so the push service in between can't read it.
 * Messages only go to the push services browsers use, never to an address of
 * someone's choosing.
 *
 * Browsers only allow push on a secure page: over HTTPS, or on localhost.
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import type { Db } from './db.ts';

export type PushTopic = 'recordings' | 'episodes';
export const PUSH_TOPICS: PushTopic[] = ['recordings', 'episodes'];

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  /** Where clicking it goes, inside Kino. */
  url: string;
  /** A message with the same tag replaces the last one. */
  tag?: string;
}

/** The push services browsers use. A subscription naming any other host is refused. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

/** Who runs this server, as push services ask; a reserved address, so nothing personal is sent. */
const CONTACT = 'mailto:kino@example.com';
const TTL_SECONDS = 24 * 3600;

const b64url = (data: Buffer): string => data.toString('base64url');
const fromB64url = (text: string): Buffer => Buffer.from(text, 'base64url');

function hmac(key: Buffer, data: Buffer): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** HKDF-SHA256 extract-and-expand for outputs of at most 32 bytes. */
function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  return hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
}

/** Whether a subscription's address belongs to a known push service. */
export function allowedEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some(pattern => pattern.test(url.hostname));
  } catch {
    return false;
  }
}

/**
 * Encrypts a message for one browser (RFC 8291): an ephemeral key agreed with
 * the browser's key and mixed with its secret gives the key and nonce for a
 * single aes128gcm record.
 */
export function encryptPayload(payload: Buffer, browserKey: Buffer, authSecret: Buffer, salt = randomBytes(16)): Buffer {
  const ephemeral = createECDH('prime256v1');
  ephemeral.generateKeys();
  const serverKey = ephemeral.getPublicKey();
  const shared = ephemeral.computeSecret(browserKey);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), browserKey, serverKey]), 32);
  const key = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // One record: the message, then 0x02 to mark it as the last.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(serverKey.length, 20);
  return Buffer.concat([header, serverKey, body]);
}

/** A VAPID key pair: the public key as browsers want it, and the private key for signing. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export function makeVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

/** The Authorization header for a push service (RFC 8292): a short-lived ES256 token for its origin. */
export function vapidHeader(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const publicKey = fromB64url(keys.publicKey);
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64url(publicKey.subarray(1, 33)), y: b64url(publicKey.subarray(33, 65)) },
    format: 'jwk',
  });
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: CONTACT })));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

export class PushService {
  private db: Db;
  private fetcher: typeof fetch;
  private keys: VapidKeys | null = null;
  /**
   * New episodes are rows added after this one. (File dates can be old for a
   * file just copied in, so new rows are told apart by id; and a restart
   * doesn't announce a library again.)
   */
  private lastItemId: number;
  /** Whether someone may see a title (an id), or use Live TV (null), by their profile's restrictions. */
  private canSee: (userId: number, itemId: number | null) => boolean;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: Db, canSee: (userId: number, itemId: number | null) => boolean, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.db = db;
    this.canSee = canSee;
    this.fetcher = fetcher;
    this.lastItemId = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM items').get() as { id: number }).id;
  }

  /** The key browsers subscribe with, made the first time it's asked for. */
  publicKey(): string {
    return this.vapid().publicKey;
  }

  private vapid(): VapidKeys {
    if (this.keys) return this.keys;
    const row = this.db.prepare("SELECT value FROM server_settings WHERE key = 'push:vapid'").get() as { value: string } | undefined;
    if (row) this.keys = JSON.parse(row.value) as VapidKeys;
    else {
      this.keys = makeVapidKeys();
      this.db.prepare("INSERT INTO server_settings (key, value) VALUES ('push:vapid', ?)").run(JSON.stringify(this.keys));
    }
    return this.keys;
  }

  subscribe(userId: number, subscription: PushSubscriptionInput, topics: PushTopic[]): void {
    if (!allowedEndpoint(subscription.endpoint)) throw new Error("That isn't a push service Kino knows.");
    const p256dh = fromB64url(subscription.keys.p256dh);
    const auth = fromB64url(subscription.keys.auth);
    if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) throw new Error("That subscription's keys aren't valid.");
    this.db.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, topics, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, topics = excluded.topics`,
    ).run(subscription.endpoint, userId, subscription.keys.p256dh, subscription.keys.auth, JSON.stringify(topics), Date.now());
  }

  unsubscribe(userId: number, endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
  }

  /** This device's subscription, if it has one: which topics it gets. */
  subscription(userId: number, endpoint: string): PushTopic[] | null {
    const row = this.db.prepare('SELECT topics FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').get(endpoint, userId) as { topics: string } | undefined;
    return row ? (JSON.parse(row.topics) as PushTopic[]) : null;
  }

  /** Sends a message to a person's devices that take this topic (or all of them, with no topic). */
  async send(userId: number, topic: PushTopic | null, message: PushMessage): Promise<number> {
    const rows = this.db.prepare('SELECT endpoint, p256dh, auth, topics FROM push_subscriptions WHERE user_id = ?').all(userId) as { endpoint: string; p256dh: string; auth: string; topics: string }[];
    let sent = 0;
    for (const row of rows) {
      if (topic && !(JSON.parse(row.topics) as PushTopic[]).includes(topic)) continue;
      try {
        const response = await this.fetcher(row.endpoint, {
          method: 'POST',
          headers: { Authorization: vapidHeader(row.endpoint, this.vapid()), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(TTL_SECONDS), Urgency: 'normal' },
          body: new Uint8Array(encryptPayload(Buffer.from(JSON.stringify(message)), fromB64url(row.p256dh), fromB64url(row.auth))),
          signal: AbortSignal.timeout(15_000),
        });
        // Gone: the browser unsubscribed or the app was removed.
        if (response.status === 404 || response.status === 410) this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(row.endpoint);
        else if (response.ok) sent++;
        else console.warn(`[push] ${new URL(row.endpoint).hostname} answered ${response.status}.`);
      } catch (error) {
        console.warn(`[push] Couldn't reach ${new URL(row.endpoint).hostname}: ${(error as Error).message}`);
      }
    }
    return sent;
  }

  /** A finished recording, to everyone with Live TV who takes recording messages. */
  async recordingFinished(recording: { id: number; title: string; subtitle: string | null }): Promise<void> {
    const users = this.db.prepare('SELECT DISTINCT user_id AS id FROM push_subscriptions').all() as { id: number }[];
    for (const user of users) {
      if (!this.canSee(user.id, null)) continue;
      await this.send(user.id, 'recordings', { title: 'Recording finished', body: recording.subtitle ? `${recording.title}: ${recording.subtitle}` : recording.title, url: '/live/recordings', tag: `recording-${recording.id}` });
    }
  }

  /**
   * New episodes since the last look, to each person who has watched some of
   * that show and may see it: one message per show.
   */
  async announceEpisodes(): Promise<void> {
    const after = this.lastItemId;
    const upTo = (this.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM items').get() as { id: number }).id;
    this.lastItemId = upTo;
    const added = this.db.prepare(
      `SELECT e.parent_id AS show_id, s.title AS show_title, COUNT(*) AS count, MIN(e.season) AS season, MIN(e.episode) AS episode
       FROM items e JOIN items s ON s.id = e.parent_id WHERE e.kind = 'episode' AND e.id > ? AND e.id <= ? GROUP BY e.parent_id`,
    ).all(after, upTo) as { show_id: number; show_title: string; count: number; season: number | null; episode: number | null }[];
    for (const show of added) {
      const watchers = this.db.prepare(
        `SELECT DISTINCT p.user_id AS id FROM progress p JOIN items e ON e.id = p.item_id JOIN push_subscriptions s ON s.user_id = p.user_id
         WHERE e.parent_id = ?`,
      ).all(show.show_id) as { id: number }[];
      for (const watcher of watchers) {
        if (!this.canSee(watcher.id, show.show_id)) continue;
        const body = show.count === 1 && show.season !== null && show.episode !== null ? `Season ${show.season}, episode ${show.episode} is here.` : `${show.count} new episodes are here.`;
        await this.send(watcher.id, 'episodes', { title: show.show_title, body, url: `/item/${show.show_id}`, tag: `show-${show.show_id}` });
      }
    }
  }

  start(): void {
    this.timer = setInterval(() => void this.announceEpisodes().catch(() => {}), 5 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
