/** Starts a Kino server on a random port against a temporary folder, with a cookie-keeping client. */
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type App, createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { retryTiming } from '../src/providers/types.ts';

/** Bytes that start like a JPEG, for stand-in image servers: Kino only saves real image data. */
export const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('stand-in image')]);

// Stand-in metadata services answer instantly; no pacing or waits between retries.
retryTiming.gapMs = 0;
retryTiming.delayMs = () => 0;

export interface Client {
  cookie: string;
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
        cookie: '',
        async call(method, url, body, headers = {}) {
          const res = await fetch(base + url, {
            method,
            headers: { ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}), ...(client.cookie ? { cookie: client.cookie } : {}), ...headers },
            body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
          });
          const setCookie = res.headers.get('set-cookie');
          if (setCookie) client.cookie = /Max-Age=0/.test(setCookie) ? '' : setCookie.split(';')[0]!;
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
