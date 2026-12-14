/**
 * Downloaded artwork is never stored as it arrived. ffmpeg decodes it and
 * writes a fresh image from the pixels alone, so whatever else a response
 * carried (trailing data, a file of another type glued on, metadata, a
 * malformed header aimed at a browser's decoder) never reaches the disk. The
 * copy is also scaled down to at most {@link MAX_IMAGE_WIDTH} pixels wide, so
 * an enormous original from Wikimedia doesn't cost every visit.
 *
 * Like every ffmpeg call here, the arguments are an array and the input
 * format is fixed by the bytes already checked (JPEG, PNG or WebP), so ffmpeg
 * never guesses a format from the data. The image goes in on stdin and only
 * the `pipe` and `file` protocols are allowed.
 */
import { spawn } from 'node:child_process';

export const MAX_IMAGE_WIDTH = 1920;
const TIMEOUT_MS = 60_000;

const DEMUXERS = { '.jpg': 'jpeg_pipe', '.png': 'png_pipe', '.webp': 'webp_pipe' } as const;

export type ImageExtension = keyof typeof DEMUXERS;

/** The extension the re-encoded copy gets: PNG stays PNG (it may be transparent), the rest become JPEG. */
export function outputExtension(input: ImageExtension): '.jpg' | '.png' {
  return input === '.png' ? '.png' : '.jpg';
}

/** `jpeg` always writes a JPEG (album and book covers); `maxWidth` scales down to that instead. */
export interface ReencodeOptions {
  jpeg?: boolean;
  maxWidth?: number;
}

/** ffmpeg arguments that read one image of type `input` from stdin and write a re-encoded copy to `out`. */
export function reencodeArgs(input: ImageExtension, out: string, options: ReencodeOptions = {}): string[] {
  const png = !options.jpeg && outputExtension(input) === '.png';
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'pipe,file',
    '-f', DEMUXERS[input], '-i', 'pipe:0',
    '-map', '0:v:0', '-frames:v', '1', '-map_metadata', '-1',
    '-vf', `scale='min(${options.maxWidth ?? MAX_IMAGE_WIDTH},iw)':-2`,
    ...(png ? ['-c:v', 'png'] : ['-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '2']),
    '-f', 'image2', '-update', '1', '-y', out,
  ];
}

/** Re-encodes `bytes` (already known to be `input`) into `out`. False if ffmpeg is missing or could not decode it. */
export function reencodeImage(ffmpegPath: string, input: ImageExtension, bytes: Uint8Array, out: string, options: ReencodeOptions = {}): Promise<boolean> {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(ffmpegPath, reencodeArgs(input, out, options), { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, timeout: TIMEOUT_MS });
    } catch {
      resolve(false);
      return;
    }
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
    // ffmpeg may stop reading early on a broken image; that is reported by its exit code.
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}
