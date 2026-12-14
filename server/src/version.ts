/** Kino's version, from package.json, as `1.2.3`; `0` if it can't be read. */
import packageInfo from '../../package.json' with { type: 'json' };

export const VERSION = typeof packageInfo.version === 'string' && /^\d+\.\d+\.\d+$/.test(packageInfo.version) ? packageInfo.version : '0';
