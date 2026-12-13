/**
 * The conversion folder is emptied at startup, not removed: in the container
 * it is a volume mounted on a read-only root, where removing it fails and
 * Kino would never start.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyFolder } from '../src/transcode.ts';
import { startServer } from './helpers.ts';

test('leftover conversions are cleared and the folder itself is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-transcodes-'));
  try {
    fs.mkdirSync(path.join(dir, 'abc123'));
    fs.writeFileSync(path.join(dir, 'abc123', 'segment-0.ts'), 'x');
    fs.writeFileSync(path.join(dir, 'stray.tmp'), 'x');
    const before = fs.statSync(dir).ino;
    emptyFolder(dir);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(fs.statSync(dir).ino, before, 'the same folder, not a new one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing conversion folder is created', async () => {
  const server = await startServer();
  try {
    assert.ok(fs.statSync(server.app.context.config.transcodeDir).isDirectory());
  } finally {
    await server.close();
  }
});
