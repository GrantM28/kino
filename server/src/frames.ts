/**
 * Still frames taken from a video, for titles and episodes no metadata source
 * has artwork for.
 *
 * A single timestamp can land on a black frame, a fade, or a title card, so
 * several points are sampled and the frame whose JPEG is largest is kept:
 * JPEG size tracks detail, which a black or flat frame lacks. Seeking before
 * the input (`-ss` first) jumps to the nearest key frame, so each grab costs a
 * few frames of decoding, not the film. Like every ffmpeg call here, the input
 * is a database path, the arguments an array, and only `file` is allowed.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';

/** The arguments for one frame at `seconds`, scaled to `width` pixels wide. */
export function frameArgs(file: string, seconds: number, width: number, out: string): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-ss', seconds.toFixed(2), '-i', file,
    '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', '-y', out,
  ];
}

function grab(ffmpegPath: string, args: string[]): Promise<boolean> {
  return new Promise(resolve => {
    execFile(ffmpegPath, args, { timeout: 60_000, windowsHide: true }, error => resolve(!error));
  });
}

/**
 * Writes the most detailed of the frames at the given fractions of the
 * runtime to `out`. Returns false if none could be taken (no ffmpeg, no video,
 * unreadable file).
 */
export async function bestFrame(ffmpegPath: string, file: string, duration: number, out: string, width: number, fractions: number[]): Promise<boolean> {
  let best: { size: number; path: string } | null = null;
  const temporaries: string[] = [];
  try {
    for (const [index, fraction] of fractions.entries()) {
      const candidate = `${out}.${index}.tmp.jpg`;
      temporaries.push(candidate);
      if (!(await grab(ffmpegPath, frameArgs(file, Math.max(0, duration * fraction), width, candidate)))) continue;
      const size = fs.existsSync(candidate) ? fs.statSync(candidate).size : 0;
      if (size > (best?.size ?? 0)) best = { size, path: candidate };
    }
    if (!best) return false;
    fs.renameSync(best.path, out);
    return true;
  } finally {
    for (const temporary of temporaries) fs.rmSync(temporary, { force: true });
  }
}
