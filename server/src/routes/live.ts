/** Live TV: tuners (admins), channels and the guide, watching, and recordings. */
import path from 'node:path';
import type { User } from '../auth.ts';
import type { Context } from '../context.ts';
import { HttpError, readJson, sendFile, sendJson } from '../http.ts';
import { canUseLiveTv, type LiveTv, LiveTvError } from '../live.ts';
import { logEvent } from '../security.ts';

export function liveRoutes(ctx: Context, live: LiveTv): void {
  const { router, db } = ctx;
  const viewer = (req: Parameters<Context['requireUser']>[0]): User => {
    const { user } = ctx.requireUser(req);
    if (!canUseLiveTv(user)) throw new HttpError(403, 'Live TV is not available on this profile.');
    return user;
  };
  /** Watching needs screen time left. */
  const watcher = (req: Parameters<Context['requireUser']>[0]): User => {
    const user = viewer(req);
    const screenTime = ctx.family.screenTime(user.id);
    if (screenTime.blocked) throw new HttpError(403, screenTime.message!);
    return user;
  };
  /** Live TV errors carry their own status. */
  const guard = async <T>(work: () => Promise<T> | T): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof LiveTvError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };
  const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
  const webAddress = (value: string | null, what: string): string | null => {
    if (value && !/^https?:\/\/\S+$/i.test(value)) throw new HttpError(400, `The ${what} must start with http:// or https://.`);
    return value;
  };

  // ---- Status for the menu ------------------------------------------------------

  router.add('GET', '/api/live', (req, res) => {
    const { user } = ctx.requireUser(req);
    const channels = canUseLiveTv(user) ? (db.prepare('SELECT COUNT(*) AS n FROM channels WHERE hidden = 0').get() as { n: number }).n : 0;
    sendJson(res, 200, { available: channels > 0, channels });
  });

  // ---- Tuners (admins) ----------------------------------------------------------

  router.add('GET', '/api/live/tuners', (req, res) => {
    ctx.requireAdmin(req);
    sendJson(res, 200, live.listTuners());
  });

  router.add('POST', '/api/live/tuners', async (req, res) => {
    const { user } = ctx.requireAdmin(req);
    const body = await readJson(req);
    const kind = body.kind === 'hdhomerun' || body.kind === 'm3u' ? body.kind : null;
    if (!kind) throw new HttpError(400, 'Choose HDHomeRun or M3U playlist.');
    const url = text(body.url, 2048);
    if (!url) throw new HttpError(400, kind === 'hdhomerun' ? "Enter the tuner's address, like 192.168.1.20." : "Enter the playlist's address.");
    if (kind === 'm3u') webAddress(url, 'playlist address');
    if (kind === 'hdhomerun' && !/^(https?:\/\/)?[\w.-]+(:\d{1,5})?\/?$/i.test(url)) throw new HttpError(400, "That doesn't look like a tuner address. Use its IP address, like 192.168.1.20.");
    const tuner = await guard(() => live.addTuner({ kind, url, guideUrl: webAddress(text(body.guideUrl, 2048), 'guide address'), name: text(body.name, 64) }));
    logEvent(db, 'settings_changed', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: `Live TV tuner added: ${tuner.name}` });
    sendJson(res, 201, tuner);
  });

  router.add('PATCH', '/api/live/tuners/:id', async (req, res, params) => {
    ctx.requireAdmin(req);
    const body = await readJson(req);
    live.updateTuner(ctx.idParam(params.id), {
      ...(typeof body.name === 'string' ? { name: body.name.slice(0, 64) } : {}),
      ...('guideUrl' in body ? { guideUrl: webAddress(text(body.guideUrl, 2048), 'guide address') } : {}),
    });
    sendJson(res, 200, live.listTuners());
  });

  router.add('POST', '/api/live/tuners/:id/refresh', async (req, res, params) => {
    ctx.requireAdmin(req);
    await guard(() => live.refreshTuner(ctx.idParam(params.id), true)).catch(error => {
      if (!(error instanceof HttpError)) throw new HttpError(502, (error as Error).message);
      throw error;
    });
    sendJson(res, 200, live.listTuners());
  });

  router.add('DELETE', '/api/live/tuners/:id', (req, res, params) => {
    const { user } = ctx.requireAdmin(req);
    live.removeTuner(ctx.idParam(params.id));
    logEvent(db, 'settings_changed', { userId: user.id, username: user.username, ip: ctx.ip(req), detail: 'Live TV tuner removed' });
    sendJson(res, 200, live.listTuners());
  });

  router.add('PUT', '/api/live/channels/:id/hidden', async (req, res, params) => {
    ctx.requireAdmin(req);
    const body = await readJson(req);
    live.setHidden(ctx.idParam(params.id), body.hidden === true);
    sendJson(res, 200, { ok: true });
  });

  // ---- Channels and the guide ---------------------------------------------------

  router.add('GET', '/api/live/channels', (req, res) => {
    const user = viewer(req);
    const all = new URL(req.url ?? '/', 'http://local').searchParams.get('all') === '1' && user.isAdmin;
    sendJson(res, 200, live.channels(all, user.id));
  });

  router.add('PUT', '/api/live/channels/:id/favorite', async (req, res, params) => {
    const user = viewer(req);
    const body = await readJson(req);
    await guard(() => live.setFavorite(user.id, ctx.idParam(params.id), body.favorite === true));
    sendJson(res, 200, { favorite: body.favorite === true });
  });

  router.add('GET', '/api/live/guide', (req, res) => {
    const user = viewer(req);
    const params = new URL(req.url ?? '/', 'http://local').searchParams;
    const from = Number(params.get('from')) || Date.now() - 30 * 60_000;
    const hours = Math.min(48, Math.max(1, Number(params.get('hours')) || 6));
    const channels = live.channels(false, user.id);
    sendJson(res, 200, { from, to: from + hours * 3600_000, channels, programs: live.programs(from, from + hours * 3600_000, channels.map(channel => channel.id)) });
  });

  router.add('GET', '/api/live/search', (req, res) => {
    viewer(req);
    const query = new URL(req.url ?? '/', 'http://local').searchParams.get('q')?.trim() ?? '';
    sendJson(res, 200, query ? live.searchGuide(query.slice(0, 100)) : []);
  });

  router.add('GET', '/api/live/logos/:name', async (req, res, params) => {
    ctx.requireUser(req);
    if (!/^channel-\d{1,12}\.[0-9a-f]{12}\.(jpg|png)$/.test(params.name ?? '')) throw new HttpError(404, 'Not found.');
    await sendFile(req, res, path.join(live.logoDir, params.name!), 'private, max-age=31536000, immutable');
  });

  // ---- Watching ---------------------------------------------------------------------

  router.add('POST', '/api/live/channels/:id/watch', async (req, res, params) => {
    watcher(req);
    sendJson(res, 200, await guard(() => live.watch(ctx.idParam(params.id))));
  });

  router.add('POST', '/api/live/recordings/:id/play', async (req, res, params) => {
    watcher(req);
    sendJson(res, 200, await guard(() => live.playRecording(ctx.idParam(params.id))));
  });

  router.add('GET', '/api/live/sessions/:id/:file', async (req, res, params) => {
    viewer(req);
    const file = live.streamFile(params.id ?? '', params.file ?? '');
    if (!file) throw new HttpError(404, 'Not found.');
    await sendFile(req, res, file, 'no-store');
  });

  router.add('DELETE', '/api/live/sessions/:id', (req, res, params) => {
    viewer(req);
    live.stopStream(params.id ?? '');
    sendJson(res, 200, { ok: true });
  });

  // ---- Recordings -------------------------------------------------------------------

  router.add('GET', '/api/live/recordings', (req, res) => {
    viewer(req);
    sendJson(res, 200, { recordings: live.recordings(), rules: live.rules() });
  });

  router.add('POST', '/api/live/recordings', async (req, res) => {
    const user = viewer(req);
    const body = await readJson(req);
    const channelId = ctx.idParam(String(body.channelId));
    const start = Number(body.start);
    if (!Number.isSafeInteger(start)) throw new HttpError(400, 'Say which showing to record.');
    let ruleId: number | null = null;
    if (body.series === true) {
      const program = live.programs(start, start + 1, [channelId]).find(entry => entry.start === start);
      if (!program) throw new HttpError(404, "That showing isn't in the guide.");
      ruleId = live.addRule(program.title, body.anyChannel === true ? null : channelId, body.newOnly === true, user.id);
    }
    const id = await guard(() => live.schedule(channelId, start, user.id, ruleId));
    sendJson(res, 201, { id, ruleId });
  });

  router.add('DELETE', '/api/live/recordings/:id', async (req, res, params) => {
    viewer(req);
    await guard(() => live.removeRecording(ctx.idParam(params.id)));
    sendJson(res, 200, { ok: true });
  });

  router.add('PATCH', '/api/live/rules/:id', async (req, res, params) => {
    viewer(req);
    const body = await readJson(req);
    const number = (value: unknown) => (value === undefined ? undefined : Number(value));
    await guard(() => live.updateRule(ctx.idParam(params.id), {
      startEarly: number(body.startEarly),
      endLate: number(body.endLate),
      keep: body.keep === null ? null : number(body.keep),
      deleteWatched: typeof body.deleteWatched === 'boolean' ? body.deleteWatched : undefined,
    }));
    sendJson(res, 200, live.rules().find(rule => rule.id === ctx.idParam(params.id)));
  });

  router.add('POST', '/api/live/recordings/:id/watched', async (req, res, params) => {
    viewer(req);
    await guard(() => live.markWatched(ctx.idParam(params.id)));
    sendJson(res, 200, { ok: true });
  });

  router.add('DELETE', '/api/live/rules/:id', (req, res, params) => {
    viewer(req);
    live.removeRule(ctx.idParam(params.id));
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/live/recordings/:id/file', async (req, res, params) => {
    viewer(req);
    const file = live.recordingFile(ctx.idParam(params.id));
    if (!file) throw new HttpError(404, 'Not found.');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file).replace(/[^\w .()-]/g, '_')}"`);
    await sendFile(req, res, file, 'private, no-store');
  });
}
