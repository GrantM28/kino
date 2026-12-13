/**
 * Audio fingerprints, and finding the stretch of audio two of them share.
 *
 * This is how intros and end credits are found: the episodes of a season play
 * the same theme, so the longest run of audio an episode shares with its
 * neighbour, near its start, is the intro; near its end, the credits.
 *
 * A fingerprint is one 32-bit hash per {@link HOP_SECONDS} of mono 8 kHz
 * audio, in the manner of Haitsma and Kalker: each bit says whether the
 * energy difference between two neighbouring frequency bands rose or fell
 * since the previous frame. The same music gives nearly the same bits even
 * after a different encode or a small volume change; unrelated audio agrees
 * on about half of them. Quiet frames get the hash 0, which never matches,
 * so two silences are not mistaken for a shared theme.
 *
 * Matching first lines the two fingerprints up: frames whose hashes agree in
 * either 16-bit half vote for the time shift between them. Each likely shift is then walked frame by frame,
 * counting frames whose hashes differ in at most {@link MAX_BIT_ERRORS} bits,
 * and the longest run that stays dense with such frames wins.
 */

export const SAMPLE_RATE = 8000;
const WINDOW = 2048;
const HOP = 512;
export const HOP_SECONDS = HOP / SAMPLE_RATE;
const BANDS = 33;
const LOW_HZ = 300;
const HIGH_HZ = 3000;
/** Frames quieter than this mean square amplitude (about -60 dBFS) count as silence. */
const SILENCE = (32768 * 0.001) ** 2;
const MAX_BIT_ERRORS = 10;
/** Unmatched frames a run may cross before it ends. */
const MAX_GAP_SECONDS = 1.5;
/** A run must be at least this share matched frames. */
const MIN_DENSITY = 0.4;
/** A run's first and last second must be mostly matched frames. */
const EDGE_SECONDS = 1;
const EDGE_DENSITY = 0.6;

// ---- Fingerprinting -------------------------------------------------------------

const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)));
const cosTable = Float64Array.from({ length: WINDOW / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / WINDOW));
const sinTable = Float64Array.from({ length: WINDOW / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / WINDOW));
const reversed = (() => {
  const bits = Math.log2(WINDOW);
  return Uint32Array.from({ length: WINDOW }, (_, i) => {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    return r;
  });
})();
/** The FFT bin each band starts at, log-spaced between {@link LOW_HZ} and {@link HIGH_HZ}. */
const bandEdges = Uint32Array.from({ length: BANDS + 1 }, (_, i) => Math.round(((LOW_HZ * (HIGH_HZ / LOW_HZ) ** (i / BANDS)) * WINDOW) / SAMPLE_RATE));

/** In-place iterative radix-2 FFT of one {@link WINDOW}-sample frame. */
function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < WINDOW; i++) {
    const j = reversed[i]!;
    if (j > i) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let size = 2; size <= WINDOW; size *= 2) {
    const half = size / 2;
    const step = WINDOW / size;
    for (let start = 0; start < WINDOW; start += size) {
      for (let k = 0; k < half; k++) {
        const c = cosTable[k * step]!;
        const s = sinTable[k * step]!;
        const a = start + k;
        const b = a + half;
        const tr = re[b]! * c - im[b]! * s;
        const ti = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

/** Fingerprints mono signed 16-bit audio at {@link SAMPLE_RATE}: one hash per hop. */
export function fingerprint(pcm: Int16Array): Uint32Array {
  const run = fingerprinter(pcm);
  while (run.step(Infinity));
  return run.hashes;
}

/**
 * The same, giving the event loop a turn every few dozen milliseconds: ten
 * minutes of audio takes a couple of seconds, and requests must not wait.
 */
export async function fingerprintAsync(pcm: Int16Array): Promise<Uint32Array> {
  const run = fingerprinter(pcm);
  while (run.step(150)) await new Promise(resolve => setImmediate(resolve));
  return run.hashes;
}

function fingerprinter(pcm: Int16Array): { hashes: Uint32Array; step(count: number): boolean } {
  const frames = pcm.length < WINDOW ? 0 : Math.floor((pcm.length - WINDOW) / HOP) + 1;
  const hashes = new Uint32Array(frames);
  const re = new Float64Array(WINDOW);
  const im = new Float64Array(WINDOW);
  let previous: Float64Array | null = null;
  let frame = 0;
  /** Hashes up to `count` more frames; returns whether any remain. */
  const step = (count: number): boolean => {
    for (const stop = Math.min(frames, frame + count); frame < stop; frame++) {
      const offset = frame * HOP;
      let power = 0;
      for (let i = 0; i < WINDOW; i++) {
        const sample = pcm[offset + i]!;
        power += sample * sample;
        re[i] = sample * hann[i]!;
        im[i] = 0;
      }
      fft(re, im);
      const energy = new Float64Array(BANDS);
      for (let band = 0; band < BANDS; band++) {
        let sum = 0;
        for (let bin = bandEdges[band]!; bin < Math.max(bandEdges[band + 1]!, bandEdges[band]! + 1); bin++) sum += re[bin]! * re[bin]! + im[bin]! * im[bin]!;
        energy[band] = sum;
      }
      if (previous && power / WINDOW > SILENCE) {
        let hash = 0;
        for (let band = 0; band < BANDS - 1; band++) {
          const now = energy[band]! - energy[band + 1]!;
          const before = previous[band]! - previous[band + 1]!;
          if (now - before > 0) hash |= 1 << band;
        }
        // 0 marks silence; a real hash of 0 becomes 1, one bit away.
        hashes[frame] = hash >>> 0 || 1;
      }
      previous = energy;
    }
    return frame < frames;
  };
  return { hashes, step };
}

// ---- Matching -------------------------------------------------------------------

function bitErrors(a: number, b: number): number {
  let x = (a ^ b) >>> 0;
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export interface SharedRun {
  /** Where the shared audio starts and ends in each fingerprint, in seconds from its own start. */
  a: { start: number; end: number };
  b: { start: number; end: number };
}

/**
 * The longest stretch of audio `a` and `b` share that is at least
 * `minSeconds` long, or null. A run longer than `maxSeconds` is refused: two
 * copies of one episode share everything, and that is no intro.
 */
export function longestSharedRun(a: Uint32Array, b: Uint32Array, minSeconds: number, maxSeconds = Infinity): SharedRun | null {
  // Index each half of b's hashes: a half survives a few bit errors far more often than a whole hash does.
  // Silence is left out, and so are halves so common they would vote for everything.
  const halves = [new Map<number, number[]>(), new Map<number, number[]>()];
  const half = (hash: number, which: number) => (which ? hash & 0xffff : hash >>> 16);
  for (let j = 0; j < b.length; j++) {
    if (!b[j]) continue;
    for (const which of [0, 1]) {
      const key = half(b[j]!, which);
      const list = halves[which]!.get(key);
      if (list) list.push(j);
      else halves[which]!.set(key, [j]);
    }
  }
  const votes = new Map<number, number>();
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    for (const which of [0, 1]) {
      const list = halves[which]!.get(half(a[i]!, which));
      if (!list || list.length > 16) continue;
      for (const j of list) votes.set(i - j, (votes.get(i - j) ?? 0) + 1);
    }
  }
  // A shift and its neighbours vote together, since an encode can move the audio by a fraction of a frame.
  const pooled = [...votes.keys()].map(shift => ({ shift, count: [-1, 0, 1].reduce((sum, d) => sum + (votes.get(shift + d) ?? 0), 0) }));
  const candidates = pooled.filter(entry => entry.count >= 4).sort((x, y) => y.count - x.count).slice(0, 8);

  const minFrames = Math.ceil(minSeconds / HOP_SECONDS);
  const maxGap = Math.round(MAX_GAP_SECONDS / HOP_SECONDS);
  let best: { start: number; end: number; shift: number; matched: number } | null = null;
  const edge = Math.round(EDGE_SECONDS / HOP_SECONDS);
  for (const { shift } of candidates) {
    const from = Math.max(0, shift);
    const to = Math.min(a.length, b.length + shift);
    const hit = new Uint8Array(Math.max(0, to - from));
    for (let i = from; i < to; i++) {
      const x = a[i]!;
      const y = b[i - shift]!;
      if (x && y && bitErrors(x, y) <= MAX_BIT_ERRORS) hit[i - from] = 1;
    }
    // Hits in the `edge` frames from `at` onwards (or backwards).
    const density = (at: number, direction: 1 | -1) => {
      let count = 0;
      for (let k = 0; k < edge; k++) count += hit[at + k * direction] ?? 0;
      return count / edge;
    };
    const close = (start: number, end: number) => {
      // A chance match just outside the theme can join the run across a gap; trim until the edges are dense.
      while (start < end && (!hit[start] || density(start, 1) < EDGE_DENSITY)) start++;
      while (end > start && (!hit[end] || density(end, -1) < EDGE_DENSITY)) end--;
      const length = end - start + 1;
      let matched = 0;
      for (let i = start; i <= end; i++) matched += hit[i]!;
      // The shift a frame either side of the true one matches nearly as long a run, but less densely: count matches, not length.
      if (length >= minFrames && matched / length >= MIN_DENSITY && (!best || matched > best.matched)) best = { start: start + from, end: end + from, shift, matched };
    };
    let runStart = -1;
    let lastMatch = -1;
    for (let i = 0; i < hit.length; i++) {
      if (!hit[i]) continue;
      if (runStart >= 0 && i - lastMatch > maxGap) {
        close(runStart, lastMatch);
        runStart = -1;
      }
      if (runStart < 0) runStart = i;
      lastMatch = i;
    }
    if (runStart >= 0) close(runStart, lastMatch);
  }
  if (!best) return null;
  const { start, end, shift } = best as { start: number; end: number; shift: number };
  const seconds = (frame: number) => Math.round(frame * HOP_SECONDS * 100) / 100;
  const run: SharedRun = {
    a: { start: seconds(start), end: seconds(end + 1) },
    b: { start: seconds(start - shift), end: seconds(end + 1 - shift) },
  };
  return run.a.end - run.a.start > maxSeconds ? null : run;
}

/** Serializes a fingerprint for storage. */
export const fingerprintToBuffer = (hashes: Uint32Array): Buffer => Buffer.from(hashes.buffer, hashes.byteOffset, hashes.byteLength);

export function fingerprintFromBuffer(data: Uint8Array): Uint32Array {
  const copy = new Uint8Array(data.byteLength - (data.byteLength % 4));
  copy.set(data.subarray(0, copy.length));
  return new Uint32Array(copy.buffer);
}
