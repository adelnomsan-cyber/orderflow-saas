import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';
import { isRtl, setLanguage, type Language } from './i18n';

export type Theme = 'light' | 'dark';

export interface Preferences {
  theme: Theme;
  language: Language;
}

interface PrefsValue extends Preferences {
  ready: boolean;
  setTheme(theme: Theme): Promise<void>;
  setLanguagePreference(language: Language): Promise<void>;
  /** Called after sign-in: adopts what the account says, falling back to what this device had. */
  load(): Promise<void>;
}

const STORAGE_KEY = 'orderflow.preferences';
const DEFAULTS: Preferences = { theme: 'light', language: 'en' };
const PrefsContext = createContext<PrefsValue | null>(null);

const readLocal = (): Preferences => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Preferences>;
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      language: parsed.language === 'ar' ? 'ar' : 'en',
    };
  } catch {
    return DEFAULTS;
  }
};

/**
 * The server's answer wins, key by key. The cache is only there to paint the first frame without
 * a flash; a stored value never overrides what the account says. A key the server has never been
 * given falls back to the cache, so a brand new account keeps whatever this device was using.
 */
export function resolvePreferences(
  server: Partial<Preferences> | undefined,
  cached: Preferences,
): Preferences {
  const pick = <T extends string>(remote: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(remote as T) ? (remote as T) : fallback;
  return {
    theme: pick(server?.theme, ['light', 'dark'] as const, cached.theme),
    language: pick(server?.language, ['en', 'ar'] as const, cached.language),
  };
}

const apply = (prefs: Preferences): void => {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.lang = prefs.language;
  root.dir = isRtl(prefs.language) ? 'rtl' : 'ltr';
  root.style.colorScheme = prefs.theme;
  setLanguage(prefs.language);
};

/**
 * Theme and language.
 *
 * They are applied to <html> before React renders (see main.tsx) so the first paint is already
 * correct, cached in localStorage so a reload keeps them with no network, and stored on the user
 * so a new device adopts the account's choice at sign-in.
 */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Preferences>(readLocal);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    apply(prefs);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  }, [prefs]);

  const save = useCallback(async (next: Preferences) => {
    setPrefs(next);
    apply(next);
    // The server copy is what makes this per user; a failure here keeps the local choice and is
    // not worth interrupting the person with, since the next save will carry it again.
    await api('/auth/preferences', { method: 'PATCH', body: next }).catch(() => undefined);
  }, []);

  /**
   * Called once a session exists, on sign-in and on every restore. The account's choice wins and
   * the cache is rewritten to match, so a change made on another device is picked up here on the
   * next load. If the call fails - offline, or no session yet - the cached choice stands and the
   * interface is still usable.
   */
  const load = useCallback(async () => {
    try {
      const result = await api<{ preferences: Partial<Preferences> }>('/auth/preferences');
      const resolved = resolvePreferences(result.preferences, readLocal());
      setPrefs(resolved);
      apply(resolved);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(resolved));
    } catch {
      // Not signed in yet, or offline: the device's own choice stands.
    } finally {
      setReady(true);
    }
  }, []);

  const value = useMemo<PrefsValue>(
    () => ({
      ...prefs,
      ready,
      load,
      setTheme: (theme) => save({ ...prefs, theme }),
      setLanguagePreference: (language) => save({ ...prefs, language }),
    }),
    [prefs, ready, load, save],
  );

  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): PrefsValue {
  const value = useContext(PrefsContext);
  if (!value) throw new Error('usePrefs must be used inside PrefsProvider');
  return value;
}
