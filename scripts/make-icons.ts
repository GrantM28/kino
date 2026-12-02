/**
 * Draws Kino's app icons (an amber square with a black play mark) as PNGs,
 * with no image library: the shapes are rasterized with 4×4 supersampling and
 * written with Node's zlib. Run with `node scripts/make-icons.ts` after
 * changing the mark; the PNGs are committed under `web/public/icons`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const AMBER = [0xf5, 0xa3, 0x00];
const INK = [0x0b, 0x0b, 0x0c];

function crc32(bytes: Buffer): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size: number, pixel: (x: number, y: number) => number[]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) row.set(pixel(x, y), 1 + x * 3);
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The play triangle, in units of the icon's width. A maskable icon keeps the
 * mark inside the central 80% safe zone, so it is drawn smaller.
 */
function icon(size: number, scale: number): Buffer {
  const [ax, ay, bx, by, cx, cy] = [0.39, 0.29, 0.39, 0.71, 0.72, 0.5].map((value, index) => (index % 2 === 0 ? 0.5 + (value - 0.5) * scale : 0.5 + (value - 0.5) * scale));
  const inside = (x: number, y: number) => {
    const d1 = (x - bx!) * (ay! - by!) - (ax! - bx!) * (y - by!);
    const d2 = (x - cx!) * (by! - cy!) - (bx! - cx!) * (y - cy!);
    const d3 = (x - ax!) * (cy! - ay!) - (cx! - ax!) * (y - ay!);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  };
  return png(size, (x, y) => {
    let covered = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size)) covered++;
    const t = covered / 16;
    return AMBER.map((channel, index) => Math.round(channel * (1 - t) + INK[index]! * t));
  });
}

const out = path.join(import.meta.dirname, '..', 'web', 'public', 'icons');
fs.mkdirSync(out, { recursive: true });
for (const [name, size, scale] of [['icon-192.png', 192, 1], ['icon-512.png', 512, 1], ['maskable-512.png', 512, 0.72], ['apple-touch-icon.png', 180, 0.9]] as const) {
  fs.writeFileSync(path.join(out, name), icon(size, scale));
  console.log(name);
}
