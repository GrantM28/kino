/**
 * Server settings an admin can change in the web app: API keys, metadata
 * sources, the scan schedule, and background jobs.
 *
 * Each one can also be set by an environment variable, and then the
 * variable wins: the page shows the setting as set by the container and
 * won't change it. Otherwise a value saved here overrides the default, is
 * kept in the database, and applies at once without a restart.
 *
 * API keys are never sent back to a browser, only whether one is set and
 * its last four characters. A new key is checked against its service
 * before it is saved.
 */
import type { Config } from './config.ts';
import type { Db } from './db.ts';

export const METADATA_SOURCES = ['tmdb', 'tvmaze', 'wikidata'] as const;

/** The setting, the environment variable that overrides it, and whether it's a secret. */
export const SETTINGS = {
  tmdbKey: { env: 'TMDB_API_KEY', secret: true },
  openSubtitlesKey: { env: 'OPENSUBTITLES_API_KEY', secret: true },
  metadataSources: { env: 'METADATA_SOURCES', secret: false },
  videoArtwork: { env: 'VIDEO_ARTWORK', secret: false },
  scanIntervalMinutes: { env: 'SCAN_INTERVAL_MINUTES', secret: false },
  detectIntros: { env: 'DETECT_INTROS', secret: false },
  trickplay: { env: 'TRICKPLAY', secret: false },
  maxTranscodes: { env: 'MAX_TRANSCODES', secret: false },
} as const;

export type SettingName = keyof typeof SETTINGS;
type Values = Pick<Config, SettingName>;

/** The settings an environment variable fixes, so the web app leaves them alone. */
export function lockedSettings(env: NodeJS.ProcessEnv): SettingName[] {
  return (Object.keys(SETTINGS) as SettingName[]).filter(name => (env[SETTINGS[name].env] ?? '').trim() !== '');
}

/** Checks a value from a browser (or the database) and returns it in its stored form; throws a message for the admin. */
function clean<K extends SettingName>(name: K, value: unknown): Values[K] {
  const fail = (message: string): never => {
    throw new SettingError(400, message);
  };
  switch (name) {
    case 'tmdbKey':
    case 'openSubtitlesKey': {
      if (value === null || value === '') return null as Values[K];
      if (typeof value !== 'string') return fail('Enter the key as text.');
      const key = value.trim();
      // TMDB v3 keys are 32 hex characters and v4 tokens are long JWTs; OpenSubtitles keys are 32 letters and digits.
      if (!/^[\w.-]{16,1000}$/.test(key)) return fail("That doesn't look like an API key. Paste it without spaces or quotes.");
      return key as Values[K];
    }
    case 'metadataSources': {
      if (!Array.isArray(value) || value.some(source => !METADATA_SOURCES.includes(source))) return fail('Unknown metadata source.');
      return [...new Set(value as string[])] as Values[K];
    }
    case 'scanIntervalMinutes': {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 7 * 24 * 60) return fail('Choose a scan interval between 0 and 10,080 minutes.');
      return value as Values[K];
    }
    case 'maxTranscodes': {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 32) return fail('Choose between 0 and 32 conversions at once.');
      return value as Values[K];
    }
    default: {
      if (typeof value !== 'boolean') return fail('Choose on or off.');
      return value as Values[K];
    }
  }
}

export class SettingError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Checks an API key with its service; throws a SettingError the admin can read. */
export type KeyCheck = (key: string) => Promise<void>;

export interface SettingView {
  locked: boolean;
  env: string;
  /** Secrets show only whether they're set and how they end. */
  value: unknown;
}

export class ServerSettings {
  private db: Db;
  private config: Config;
  private locked: Set<SettingName>;
  private checks: Partial<Record<SettingName, KeyCheck>>;
  private listeners: ((changed: SettingName[]) => void)[] = [];

  constructor(db: Db, config: Config, checks: Partial<Record<SettingName, KeyCheck>> = {}) {
    this.db = db;
    this.config = config;
    this.locked = new Set(config.lockedSettings);
    this.checks = checks;
  }

  /** Puts saved values into the config, for the settings no environment variable fixes. Run before services start. */
  load(): void {
    for (const row of this.db.prepare("SELECT key, value FROM server_settings WHERE key LIKE 'setting:%'").all() as { key: string; value: string }[]) {
      const name = row.key.slice('setting:'.length) as SettingName;
      if (!(name in SETTINGS) || this.locked.has(name)) continue;
      try {
        (this.config as unknown as Record<string, unknown>)[name] = clean(name, JSON.parse(row.value));
      } catch {
        console.warn(`[settings] ignoring a saved ${name} that is no longer valid`);
      }
    }
  }

  /** Runs after settings change, with the names that changed. */
  onChange(listener: (changed: SettingName[]) => void): void {
    this.listeners.push(listener);
  }

  view(): Record<SettingName, SettingView> {
    const result = {} as Record<SettingName, SettingView>;
    for (const name of Object.keys(SETTINGS) as SettingName[]) {
      const value = this.config[name];
      result[name] = {
        locked: this.locked.has(name),
        env: SETTINGS[name].env,
        value: SETTINGS[name].secret ? { set: !!value, last4: typeof value === 'string' && value.length >= 12 ? value.slice(-4) : null } : value,
      };
    }
    return result;
  }

  /** Checks a key with its service: the one given, or the one in use. */
  async check(name: 'tmdbKey' | 'openSubtitlesKey', key?: string): Promise<void> {
    const value = key === undefined ? this.config[name] : clean(name, key);
    if (!value) throw new SettingError(400, 'There is no key to check.');
    await this.checks[name]?.(value);
  }

  /** Validates and applies a change; a new key is checked first. Nothing is saved if anything fails. */
  async update(patch: Record<string, unknown>): Promise<void> {
    const changes: [SettingName, unknown][] = [];
    for (const [name, raw] of Object.entries(patch)) {
      if (!(name in SETTINGS)) throw new SettingError(400, `Unknown setting ${name}.`);
      const setting = name as SettingName;
      if (this.locked.has(setting)) throw new SettingError(409, `${SETTINGS[setting].env} is set in the container, so it can't be changed here.`);
      changes.push([setting, clean(setting, raw)]);
    }
    for (const [name, value] of changes) {
      const check = this.checks[name];
      if (check && typeof value === 'string' && value !== this.config[name]) await check(value);
    }
    const store = this.db.prepare("INSERT INTO server_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
    for (const [name, value] of changes) {
      store.run(`setting:${name}`, JSON.stringify(value));
      (this.config as unknown as Record<string, unknown>)[name] = value;
    }
    const changed = changes.map(([name]) => name);
    if (changed.length) for (const listener of this.listeners) listener(changed);
  }
}
