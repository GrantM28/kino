// What Settings → Server says when the GPU isn't used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gpuNote } from '../src/transcode.ts';

test('a container with no /dev/dri is told how to add the GPU', () => {
  const missing = path.join(os.tmpdir(), `kino-no-dri-${process.pid}`, 'renderD128');
  assert.match(gpuNote(missing, true) ?? '', /no GPU/);
});

test('an empty /dev/dri (a host without a GPU) and installs outside Docker say nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-dri-'));
  try {
    assert.equal(gpuNote(path.join(dir, 'renderD128'), true), null);
    assert.equal(gpuNote(path.join(dir, 'renderD128', 'x'), false), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a device Kino may open needs no note', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-dri-'));
  try {
    const device = path.join(dir, 'renderD128');
    fs.writeFileSync(device, '');
    assert.equal(gpuNote(device, true), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a device Kino may not open names its group', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-dri-'));
  try {
    const device = path.join(dir, 'renderD128');
    fs.writeFileSync(device, '');
    fs.chmodSync(device, 0o000);
    assert.match(gpuNote(device, true) ?? '', new RegExp(`group ${fs.statSync(device).gid}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
