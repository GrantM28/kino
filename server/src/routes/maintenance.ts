/**
 * Keeping the server well: its health, backing up and restoring its
 * database (admins only), and each person's push notifications.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { inspectBackup, makeBackup, MAX_RESTORE_BYTES, RestoreError, restorePending, cancelRestore, stageRestore } from '../backup.ts';
import type { Context } from '../context.ts';
import { schemaVersion } from '../db.ts';
import { checkHealth, overall } from '../health.ts';
import { HttpError, readJson, sendJson } from '../http.ts';
import { PUSH_TOPICS, type PushSubscriptionInput, type PushTopic } from '../push.ts';
import { logEvent } from '../security.ts';

export function maintenanceRoutes(ctx: Context, restart: () => void): void {
  const { db, router, config } = ctx;

  // ---- Health ---------------------------------------------------------------------

  router.add('GET', '/api/admin/health', async (req, res) => {
    ctx.requireAdmin(req);
    const encoder = await Promise.race([ctx.transcoder.detect(), new Promise<null>(resolve => setTimeout(() => resolve(null), 3000))]);
    const checks = checkHealth(db, config, ctx.libraries.list(), encoder);
    sendJson(res, 200, { status: overall(checks), checks, restorePending: restorePending(config.dataDir) });
  });

  // ---- Backup and restore -----------------------------------------------------------

  router.add('GET', '/api/admin/backup', async (req, res) => {
    const { user } = ctx.requireAdmin(req);
    const file = makeBackup(db, path.join(config.dataDir, 'backups'));
    logEvent(db, 'backup_downloaded', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    const size = fs.statSync(file).size;
    res.writeHead(200, {
      'Content-Type': 'application/x-sqlite3',
      'Content-Length': size,
      'Content-Disposition': `attachment; filename="${path.basename(file)}"`,
      'Cache-Control': 'no-store',
    });
    try {
      await pipeline(fs.createReadStream(file), res);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  router.add('POST', '/api/admin/restore', async (req, res) => {
    const { user } = ctx.requireAdmin(req);
    const declared = Number(req.headers['content-length']);
    if (declared > MAX_RESTORE_BYTES) throw new HttpError(413, 'That file is too big to be a Kino backup.');
    const upload = path.join(config.dataDir, `restore-upload-${Date.now()}.db`);
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        done(received > MAX_RESTORE_BYTES ? new HttpError(413, 'That file is too big to be a Kino backup.') : null, chunk);
      },
    });
    try {
      // Saving the upload is the point: an admin's backup, under a name Kino chooses, checked by inspectBackup before anything uses it.
      // codeql[js/http-to-file-access]
      const saved = fs.createWriteStream(upload);
      await pipeline(req, limit, saved);
      const summary = inspectBackup(upload, schemaVersion());
      stageRestore(config.dataDir, upload);
      logEvent(db, 'backup_restore_staged', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `${summary.users} users, ${summary.titles} titles` });
      sendJson(res, 200, { staged: true, summary });
    } catch (error) {
      fs.rmSync(upload, { force: true });
      if (error instanceof RestoreError) throw new HttpError(400, error.message);
      throw error;
    }
  });

  router.add('DELETE', '/api/admin/restore', (req, res) => {
    ctx.requireAdmin(req);
    cancelRestore(config.dataDir);
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/admin/restart', (req, res) => {
    const { user } = ctx.requireAdmin(req);
    logEvent(db, 'server_restarted', { userId: user.id, username: user.username, ip: ctx.ip(req) });
    sendJson(res, 200, { ok: true });
    // Docker's restart policy brings it back; the answer goes out first.
    setTimeout(restart, 500);
  });

  // ---- Push notifications --------------------------------------------------------------

  router.add('GET', '/api/push/key', (req, res) => {
    ctx.requireUser(req);
    sendJson(res, 200, { publicKey: ctx.push.publicKey(), topics: PUSH_TOPICS });
  });

  /** Which topics this device gets, if it's subscribed. */
  router.add('POST', '/api/push/status', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    sendJson(res, 200, { topics: typeof body.endpoint === 'string' ? ctx.push.subscription(user.id, body.endpoint) : null });
  });

  router.add('POST', '/api/push/subscribe', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    const subscription = body.subscription as PushSubscriptionInput | undefined;
    if (!subscription || typeof subscription.endpoint !== 'string' || typeof subscription.keys?.p256dh !== 'string' || typeof subscription.keys?.auth !== 'string') {
      throw new HttpError(400, 'Send the subscription from the browser.');
    }
    const topics = Array.isArray(body.topics) ? (body.topics as unknown[]).filter((topic): topic is PushTopic => PUSH_TOPICS.includes(topic as PushTopic)) : PUSH_TOPICS;
    try {
      ctx.push.subscribe(user.id, subscription, topics);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    sendJson(res, 200, { topics });
  });

  router.add('DELETE', '/api/push/subscribe', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const body = await readJson(req);
    if (typeof body.endpoint === 'string') ctx.push.unsubscribe(user.id, body.endpoint);
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/push/test', async (req, res) => {
    const { user } = ctx.requireUser(req);
    const sent = await ctx.push.send(user.id, null, { title: 'Kino', body: 'Notifications are working on this device.', url: '/', tag: 'test' });
    sendJson(res, 200, { sent });
  });
}
