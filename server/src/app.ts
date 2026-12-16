/**
 * The HTTP application: wires the route modules to one server, applies the
 * security headers and cross-site checks every request passes through, and
 * serves the built web app with single-page fallback.
 *
 * Cross-site request forgery is blocked twice over: every state-changing
 * request must be `application/json`, which a cross-site form cannot send
 * without a CORS preflight this server never grants, and a browser-sent
 * `Origin` (or, failing that, `Sec-Fetch-Site`) must say the request came
 * from this site. The session cookie is also `SameSite=Lax`.
 */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pruneSessions } from './auth.ts';
import type { Config } from './config.ts';
import { type Context, createContext } from './context.ts';
import { type Db, openDatabase } from './db.ts';
import { HttpError, Router, sendFile, sendJson } from './http.ts';
import { LibraryManager } from './libraries.ts';
import { MetadataService } from './metadata.ts';
import { audioRoutes } from './routes/audio.ts';
import { accountRoutes } from './routes/accounts.ts';
import { adminRoutes } from './routes/admin.ts';
import { editingRoutes } from './routes/editing.ts';
import { mediaRoutes } from './routes/media.ts';
import { profileRoutes } from './routes/profiles.ts';
import { familyRoutes } from './routes/family.ts';
import { liveRoutes } from './routes/live.ts';
import { maintenanceRoutes } from './routes/maintenance.ts';
import { roomRoutes } from './routes/rooms.ts';
import { LiveTv } from './live.ts';
import { RoomService } from './rooms.ts';
import { pruneEvents, securityHeaders } from './security.ts';
import { Transcoder } from './transcode.ts';
import { TrickplayService } from './trickplay.ts';
import { KeyframeIndex } from './keyframes.ts';
import { MarkerService } from './markers.ts';
import { checkOpenSubtitlesKey, OpenSubtitles } from './opensubtitles.ts';
import { checkTmdbKey } from './providers/tmdb.ts';
import { ServerSettings } from './settings.ts';
import { VERSION } from './version.ts';

export interface App {
  server: http.Server;
  db: Db;
  context: Context;
  libraries: LibraryManager;
  rooms: RoomService;
  live: LiveTv;
  close(): Promise<void>;
}

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Refuses a state-changing request that a browser says came from another site. */
function checkSameSite(req: IncomingMessage): void {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      throw new HttpError(403, 'Cross-site request blocked.');
    }
    if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request blocked.');
  } else if (origin === 'null' || req.headers['sec-fetch-site'] === 'cross-site') {
    throw new HttpError(403, 'Cross-site request blocked.');
  }
  // A backup being restored is the one upload sent as itself; like JSON, its type can't be sent cross-site without the browser asking first.
  if (req.url === '/api/admin/restore' && req.headers['content-type']?.toLowerCase() === BACKUP_TYPE) return;
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
}

/** The content type a backup is uploaded as. */
export const BACKUP_TYPE = 'application/x-sqlite3';

export function createApp(config: Config): App {
  const db = openDatabase(config.dataDir);
  // Saved settings go into the config before anything reads it.
  const settings = new ServerSettings(db, config, { tmdbKey: checkTmdbKey, openSubtitlesKey: key => checkOpenSubtitlesKey(key, VERSION) });
  settings.load();
  const metadata = new MetadataService(db, config.dataDir, config.tmdbKey, config.metadataSources, config.ffmpegPath, config.videoArtwork ? config.ffmpegPath : null);
  metadata.normalizeStoredGenres();
  const libraries = new LibraryManager(db, metadata, config.ffprobePath, config.libraryRoots);
  const transcoder = new Transcoder(config);
  const trickplay = new TrickplayService(config.dataDir, config.ffmpegPath, config.trickplay);
  const keyframes = new KeyframeIndex(config.dataDir, config.ffprobePath);
  const markers = new MarkerService(db, config.ffmpegPath, config.detectIntros);
  libraries.onScanned = () => markers.queueChanged();
  /**
   * Whether anyone is watching: a stream is being converted, or a player saved
   * its place lately (it does every 10 seconds). Background work that reads
   * the library waits while this is true, so playback has the disk to itself.
   */
  const watching = (): boolean =>
    transcoder.activity().length > 0 || !!db.prepare('SELECT 1 FROM progress WHERE updated_at > ? LIMIT 1').get(Date.now() - 45_000);
  markers.busy = watching;
  libraries.audio = { ffmpegPath: config.ffmpegPath, artDir: path.join(config.dataDir, 'audio-art') };
  libraries.watchFolders();
  const router = new Router();
  const openSubtitles = new OpenSubtitles(db, config.openSubtitlesKey, VERSION);
  const context = createContext({ db, config, router, libraries, metadata, transcoder, trickplay, keyframes, markers, settings, openSubtitles });

  accountRoutes(context);
  adminRoutes(context);
  mediaRoutes(context);
  editingRoutes(context);
  profileRoutes(context);
  familyRoutes(context);
  audioRoutes(context);
  const rooms = new RoomService(db);
  roomRoutes(context, rooms);
  const live = new LiveTv(db, config, transcoder);
  liveRoutes(context, live);
  // A restart is a clean stop: Docker's restart policy starts Kino again.
  maintenanceRoutes(context, () => process.kill(process.pid, 'SIGTERM'));
  live.start();
  live.onRecorded = recording => void context.push.recordingFinished(recording).catch(() => {});
  context.push.start();
  router.add('GET', '/healthz', (_req, res) => sendJson(res, 200, { ok: true }));

  async function serveWeb(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const root = config.webDir;
    const candidate = path.resolve(root, '.' + decodeURIComponent(pathname));
    if (candidate.startsWith(root + path.sep) && pathname !== '/') {
      try {
        const immutable = pathname.startsWith('/assets/');
        await sendFile(req, res, candidate, immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
        return;
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 404) throw error;
      }
    }
    if (pathname.startsWith('/assets/') || path.extname(pathname)) throw new HttpError(404, 'Not found.');
    try {
      await sendFile(req, res, path.join(root, 'index.html'), 'no-cache');
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('The web app has not been built. Run `npm run build`.');
    }
  }

  const server = http.createServer(async (req, res) => {
    securityHeaders(res, config.https);
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://local');
      if (STATE_CHANGING.has(method)) checkSameSite(req);
      else if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      const match = router.match(method, url.pathname);
      if (match === 'method') throw new HttpError(405, 'Method not allowed.');
      if (match) {
        await match.handler(req, res, match.params);
        return;
      }
      if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found.');
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      await serveWeb(req, res, url.pathname);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message });
      } else if (error instanceof URIError) {
        sendJson(res, 400, { error: 'Bad request.' });
      } else {
        // Details go to the server log only; the client gets a generic message.
        console.error('[http]', error);
        sendJson(res, 500, { error: 'Something went wrong on the server.' });
      }
    }
  });
  // Time allowed to receive a request (not to send a response, so long streams are unaffected).
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 10_000;
  server.maxHeadersCount = 100;
  server.maxRequestsPerSocket = 0;

  const timers: NodeJS.Timeout[] = [
    setInterval(() => {
      pruneSessions(db);
      pruneEvents(db);
    }, 3_600_000),
  ];
  for (const timer of timers) timer.unref();
  let scanTimer: NodeJS.Timeout | null = null;
  // A scheduled scan that comes due while someone is watching waits for them to stop. Scans started by hand don't wait.
  let deferredScan: NodeJS.Timeout | null = null;
  const scheduledScan = () => {
    if (deferredScan) return;
    if (!watching()) return libraries.scan();
    deferredScan = setInterval(() => {
      if (watching()) return;
      clearInterval(deferredScan!);
      deferredScan = null;
      libraries.scan();
    }, 60_000);
    deferredScan.unref();
  };
  const scheduleScans = () => {
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = config.scanIntervalMinutes > 0 ? setInterval(scheduledScan, config.scanIntervalMinutes * 60_000) : null;
    scanTimer?.unref();
  };
  scheduleScans();

  // A setting changed in the web app takes effect at once.
  settings.onChange(changed => {
    if (changed.includes('tmdbKey') || changed.includes('metadataSources')) {
      metadata.configure(config.tmdbKey, config.metadataSources);
      context.charts.clear();
    }
    if (changed.includes('videoArtwork')) metadata.setFrameFfmpeg(config.videoArtwork ? config.ffmpegPath : null);
    if (changed.includes('openSubtitlesKey')) openSubtitles.setKey(config.openSubtitlesKey);
    if (changed.includes('detectIntros')) markers.setEnabled(config.detectIntros);
    if (changed.includes('trickplay')) trickplay.setEnabled(config.trickplay);
    if (changed.includes('scanIntervalMinutes')) scheduleScans();
    // maxTranscodes is read from the config on each new conversion.
  });
  void transcoder.detect();

  return {
    server,
    db,
    context,
    libraries,
    rooms,
    live,
    async close() {
      for (const timer of timers) clearInterval(timer);
      if (scanTimer) clearInterval(scanTimer);
      if (deferredScan) clearInterval(deferredScan);
      libraries.stop();
      markers.stop();
      rooms.close();
      live.stop();
      context.push.stop();
      transcoder.close();
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await libraries.idle();
      await markers.idle();
      db.close();
    },
  };
}
