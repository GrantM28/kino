/** Starts a Kino server on a random port against a temporary folder, with a cookie-keeping client. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type App, createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { retryTiming } from '../src/providers/types.ts';

/** Whether ffmpeg is installed: CI and the Docker build have it, so every test runs there. */
export const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * A small real image for stand-in image servers. Kino stores artwork only as
 * ffmpeg's re-encoding of it, so without ffmpeg this is just the format's
 * signature and no artwork gets saved.
 */
function testImage(codec: 'mjpeg' | 'png'): Uint8Array<ArrayBuffer> {
  if (!hasFfmpeg) return new Uint8Array(codec === 'png' ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] : [0xff, 0xd8, 0xff, 0xe0]);
  return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=orange:s=64x96', '-frames:v', '1', '-c:v', codec, '-f', 'image2pipe', 'pipe:1']);
}
export const TEST_JPEG = testImage('mjpeg');
export const TEST_PNG = testImage('png');

/** Settings for suites that check artwork: the real ffmpeg where there is one, with nothing else that would use it. */
export const ARTWORK_ENV: Record<string, string> = hasFfmpeg ? { FFMPEG_PATH: 'ffmpeg', VIDEO_ARTWORK: 'false', TRICKPLAY: 'false' } : {};

// Stand-in metadata services answer instantly; no pacing or waits between retries.
retryTiming.gapMs = 0;
retryTiming.delayMs = () => 0;

export interface Client {
  /** Every cookie the server has set and not cleared, as a Cookie header. */
  readonly cookie: string;
  /** The cookies by name, to inspect or tamper with. */
  jar: Map<string, string>;
  call(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; data: any; headers: Headers }>;
}

export interface TestServer {
  app: App;
  base: string;
  root: string;
  client(): Client;
  close(): Promise<void>;
}

export async function startServer(env: Record<string, string> = {}): Promise<TestServer> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-test-'));
  const config = loadConfig({
    DATA_DIR: path.join(root, 'data'),
    WEB_DIR: path.join(root, 'web'),
    SCAN_INTERVAL_MINUTES: '0',
    FFPROBE_PATH: 'kino-no-ffprobe',
    FFMPEG_PATH: 'kino-no-ffmpeg',
    // Tests never reach real metadata services; suites that need them supply stand-ins.
    METADATA_SOURCES: 'none',
    ...env,
  });
  const app = createApp(config);
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  return {
    app,
    base,
    root,
    client() {
      const client: Client = {
        jar: new Map(),
        get cookie() {
          return [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ');
        },
        async call(method, url, body, headers = {}) {
          const res = await fetch(base + url, {
            method,
            headers: { ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}), ...(client.cookie ? { cookie: client.cookie } : {}), ...headers },
            body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
          });
          for (const header of res.headers.getSetCookie()) {
            const [pair] = header.split(';');
            const at = pair!.indexOf('=');
            const name = pair!.slice(0, at);
            if (/Max-Age=0/.test(header)) client.jar.delete(name);
            else client.jar.set(name, pair!.slice(at + 1));
          }
          const text = await res.text();
          let data: unknown = text;
          try {
            data = JSON.parse(text);
          } catch {
            // Not JSON.
          }
          return { status: res.status, data, headers: res.headers };
        },
      };
      return client;
    },
    async close() {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
