/**
 * This app's version. Android reads it from the build (versionName and
 * versionCode come from package.json and the CI run number, the commit from
 * the CI checkout); Apple TV, and a build without them, fall back to package.json.
 */
import { NativeModules } from 'react-native';
import packageJson from '../package.json';

type Constants = { versionName?: string; versionCode?: number; commit?: string };

function nativeConstants(): Constants {
  const module = NativeModules.KinoDevice as (Constants & { getConstants?: () => Constants }) | undefined;
  if (!module) return {};
  return { ...module.getConstants?.(), ...(module.versionName ? { versionName: module.versionName, versionCode: module.versionCode, commit: module.commit } : {}) };
}

const native = nativeConstants();

export const APP_VERSION: string = native.versionName || packageJson.version;
/** The CI run that built this app, or null for a local build. */
export const APP_BUILD: number | null = native.versionCode && native.versionCode > 1 ? native.versionCode : null;
/** The commit it was built from, or null for a local build. */
export const APP_COMMIT: string | null = native.commit && native.commit !== 'local' ? native.commit : null;
