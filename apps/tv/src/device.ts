/**
 * What this TV's player can play, sent to the server so it can choose direct
 * play or conversion. Android asks the TV's decoders (see KinoDeviceModule);
 * Apple TV's player is known ahead of time.
 */
import { NativeModules, Platform } from 'react-native';
import type { Capabilities } from './api';

let cached: Capabilities | null = null;

const SAFE: Capabilities = {
  containers: ['mp4'],
  videoCodecs: ['h264'],
  audioCodecs: ['aac', 'mp3'],
  tenBit: false,
  nativeHls: true,
};

export async function capabilities(): Promise<Capabilities> {
  if (cached) return cached;
  if (Platform.OS === 'ios') {
    // AVPlayer: MP4 and MOV only (no Matroska or WebM); HEVC and Dolby audio in hardware.
    cached = { containers: ['mp4'], videoCodecs: ['h264', 'hevc'], audioCodecs: ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac'], tenBit: true, nativeHls: true };
    return cached;
  }
  const device = NativeModules.KinoDevice as { capabilities(): Promise<Capabilities> } | undefined;
  try {
    cached = device ? await device.capabilities() : SAFE;
  } catch {
    cached = SAFE;
  }
  return cached;
}
