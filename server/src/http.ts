/**
 * Small HTTP helpers over `node:http`: a pattern router, JSON in and out,
 * cookies, and file serving with byte ranges (which video seeking needs).
 * JSON and the web app's text files are compressed for clients that accept it.
 *
 * Kept dependency-free on purpose; if routing grows complex this is the one
 * place to swap in a framework.
 */
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Params = Record<string, string>;
export type Handler = (req: IncomingMessage, res: ServerResponse, params: Params) => Promise<void> | void;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pathPattern: string, handler: Handler): void {
    const keys: string[] = [];
    const source = pathPattern.replace(/:(\w+)/g, (_, key: string) => {
      keys.push(key);
      return '([^/]+)';
    });
    this.routes.push({ method, pattern: new RegExp(`^${source}$`), keys, handler });
  }

  /** Finds the handler for a request; distinguishes "no such path" from "wrong method". */
  match(method: string, pathname: string): { handler: Handler; params: Params } | 'method' | null {
    let pathMatched = false;
    for (const route of this.routes) {
      const match = route.pattern.exec(pathname);
      if (!match) continue;
      pathMatched = true;
      if (route.method !== method && !(route.method === 'GET' && method === 'HEAD')) continue;
      const params: Params = {};
      route.keys.forEach((key, index) => (params[key] = decodeURIComponent(match[index + 1]!)));
      return { handler: route.handler, params };
    }
    return pathMatched ? 'method' : null;
  }
}

/** Below this, compressing saves less than it costs. */
const COMPRESS_MIN_BYTES = 1024;

/** The best encoding the client accepts: brotli, then gzip, or none. */
export function acceptedEncoding(req: IncomingMessage | undefined): 'br' | 'gzip' | null {
  const header = String(req?.headers['accept-encoding'] ?? '').toLowerCase();
  const accepts = (name: string) => header.split(',').some(part => {
    const [token, ...params] = part.trim().split(';');
    return token === name && !params.some(param => /^\s*q=0(\.0*)?\s*$/.test(param));
  });
  return accepts('br') ? 'br' : accepts('gzip') ? 'gzip' : null;
}

/** Compresses with settings quick enough to run on every response. */
function compress(body: Buffer, encoding: 'br' | 'gzip'): Buffer {
  return encoding === 'br'
    ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
    : zlib.gzipSync(body, { level: 6 });
}

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  let body: Buffer = Buffer.from(JSON.stringify(data));
  const headers: Record<string, string | number> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  const encoding = body.length >= COMPRESS_MIN_BYTES ? acceptedEncoding(res.req) : null;
  if (encoding) {
    body = compress(body, encoding);
    headers['Content-Encoding'] = encoding;
  }
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

export async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

export function cookieHeader(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t', '.wmv': 'video/x-ms-wmv', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.wav': 'audio/wav',
  '.woff2': 'font/woff2', '.vtt': 'text/vtt; charset=utf-8', '.webmanifest': 'application/manifest+json'
};

export const mimeType = (file: string): string => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

/** Text files worth compressing: the web app's scripts, styles and pages, and subtitles. */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.vtt']);
const COMPRESSED_CACHE_BYTES = 32 << 20;
const MAX_COMPRESSED_FILE_BYTES = 8 << 20;
/** Compressed copies of files, kept while the file is unchanged, so each is compressed once. */
const compressedCache = new Map<string, Buffer>();
let compressedCacheBytes = 0;

function compressedFile(file: string, stat: fs.Stats, encoding: 'br' | 'gzip'): Buffer {
  const key = `${encoding}:${stat.mtimeMs}:${stat.size}:${file}`;
  const cached = compressedCache.get(key);
  if (cached) {
    // Most recently used goes last; the oldest are dropped first.
    compressedCache.delete(key);
    compressedCache.set(key, cached);
    return cached;
  }
  const body = compress(fs.readFileSync(file), encoding);
  compressedCache.set(key, body);
  compressedCacheBytes += body.length;
  for (const [oldKey, old] of compressedCache) {
    if (compressedCacheBytes <= COMPRESSED_CACHE_BYTES) break;
    compressedCache.delete(oldKey);
    compressedCacheBytes -= old.length;
  }
  return body;
}

/** Whether the client's copy, from `If-Modified-Since`, is still current. */
function notModified(req: IncomingMessage, stat: fs.Stats): boolean {
  const since = req.headers['if-modified-since'];
  if (!since || req.headers.range) return false;
  const time = Date.parse(since);
  // Last-Modified has whole seconds.
  return !Number.isNaN(time) && Math.floor(stat.mtimeMs / 1000) * 1000 <= time;
}

/**
 * Sends a file, honoring a single `Range: bytes=start-end` request.
 * Browsers fetch video this way to seek without downloading the whole file.
 */
export async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, cacheControl: string): Promise<void> {
  let stat;
  try {
    stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error();
  } catch {
    throw new HttpError(404, 'File not found.');
  }
  const headers: Record<string, string | number> = {
    'Content-Type': mimeType(file),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'Last-Modified': stat.mtime.toUTCString(),
  };
  if (notModified(req, stat) && !/no-store/.test(cacheControl)) {
    res.writeHead(304, { 'Cache-Control': cacheControl, 'Last-Modified': headers['Last-Modified'] as string }).end();
    return;
  }
  const range = req.headers.range;
  const extension = path.extname(file).toLowerCase();
  if (!range && COMPRESSIBLE.has(extension) && stat.size >= COMPRESS_MIN_BYTES && stat.size <= MAX_COMPRESSED_FILE_BYTES) {
    const encoding = acceptedEncoding(req);
    if (encoding) {
      const body = compressedFile(file, stat, encoding);
      delete headers['Accept-Ranges'];
      res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': body.length, Vary: 'Accept-Encoding' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
  }
  let start = 0;
  let end = stat.size - 1;
  let status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), stat.size - 1);
    } else {
      start = Math.max(0, stat.size - Number(match[2]));
    }
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['Content-Length'] = stat.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
