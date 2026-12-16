/**
 * Settings that belong to this TV rather than the Kino account, kept on the
 * device: a TV and a phone signed in as the same person can differ.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface DeviceSettings {
  /** Play the logo animation when the app opens. */
  launchAnimation: boolean;
  /** Minutes with no button pressed before artwork drifts across the screen (0: never). */
  screensaverMinutes: number;
}

const KEY = 'kino.device';
const DEFAULTS: DeviceSettings = { launchAnimation: true, screensaverMinutes: 10 };

export async function loadDeviceSettings(): Promise<DeviceSettings> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    return { ...DEFAULTS, ...(saved ? JSON.parse(saved) : {}) };
  } catch {
    return DEFAULTS;
  }
}

export async function saveDeviceSettings(settings: DeviceSettings): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(settings));
}
