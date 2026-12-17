/**
 * The preference model, deliberately free of React and of the DOM so it can be tested directly
 * and read without a browser: which of the two stored choices wins, and what a valid choice is.
 */
export type Theme = 'light' | 'dark';
export type Language = 'en' | 'ar';

export interface Preferences {
  theme: Theme;
  language: Language;
}

export const DEFAULT_PREFERENCES: Preferences = { theme: 'light', language: 'en' };
export const PREFERENCES_STORAGE_KEY = 'orderflow.preferences';

/**
 * The server's answer wins, key by key. The cache is only there to paint the first frame without
 * a flash; a stored value never overrides what the account says. A key the server has never been
 * given falls back to the cache, so a brand new account keeps whatever this device was using.
 */
export function resolvePreferences(server: Partial<Preferences> | undefined, cached: Preferences): Preferences {
  const pick = <T extends string>(remote: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(remote as T) ? (remote as T) : fallback;
  return {
    theme: pick(server?.theme, ['light', 'dark'] as const, cached.theme),
    language: pick(server?.language, ['en', 'ar'] as const, cached.language),
  };
}

/** What this device last used, or the defaults when there is nothing usable stored. */
export function readCachedPreferences(read: (key: string) => string | null): Preferences {
  try {
    const raw = read(PREFERENCES_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return resolvePreferences(parsed, DEFAULT_PREFERENCES);
  } catch {
    return DEFAULT_PREFERENCES;
  }
}
