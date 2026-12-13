/** Synthetic music for the intro-detection tests: seeded, so every run hears the same thing. */
import { SAMPLE_RATE } from '../src/fingerprint.ts';

/** A small seeded random generator, so every run hears the same music. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `seconds` of music: a new three-note chord with harmonics every quarter second, plus a little hiss. */
export function music(seconds: number, seed: number): Float64Array {
  const next = random(seed);
  const out = new Float64Array(Math.round(seconds * SAMPLE_RATE));
  const noteLength = SAMPLE_RATE / 4;
  for (let start = 0; start < out.length; start += noteLength) {
    const notes = Array.from({ length: 3 }, () => 220 * 2 ** (Math.floor(next() * 30) / 12));
    for (let i = 0; i < noteLength && start + i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      const envelope = Math.min(1, i / 200) * Math.exp(-3 * t);
      let value = 0;
      for (const frequency of notes) value += Math.sin(2 * Math.PI * frequency * t) + 0.4 * Math.sin(4 * Math.PI * frequency * t);
      out[start + i] = value * envelope * 2500 + (next() - 0.5) * 200;
    }
  }
  return out;
}

export function toPcm(...parts: Float64Array[]): Int16Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const pcm = new Int16Array(total);
  let at = 0;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) pcm[at + i] = Math.max(-32768, Math.min(32767, Math.round(part[i]!)));
    at += part.length;
  }
  return pcm;
}

/** The theme as another encode might give it: quieter, with its own hiss. */
export function reencode(part: Float64Array, seed: number): Float64Array {
  const next = random(seed);
  return part.map(value => value * 0.8 + (next() - 0.5) * 300);
}

export const silence = (seconds: number) => new Float64Array(Math.round(seconds * SAMPLE_RATE));

/** A WAV file of mono 16-bit samples at the fingerprint sample rate, for ffmpeg to read. */
export function wav(pcm: Int16Array): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}
