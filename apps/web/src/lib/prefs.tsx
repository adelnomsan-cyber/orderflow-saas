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

  const load = useCallback(async () => {
    try {
      const result = await api<{ preferences: Partial<Preferences> }>('/auth/preferences');
      const merged: Preferences = {
        theme: result.preferences.theme === 'dark' ? 'dark' : result.preferences.theme === 'light' ? 'light' : prefs.theme,
        language:
          result.preferences.language === 'ar' ? 'ar' : result.preferences.language === 'en' ? 'en' : prefs.language,
      };
      setPrefs(merged);
      apply(merged);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // Not signed in yet, or offline: the device's own choice stands.
    } finally {
      setReady(true);
    }
  }, [prefs.theme, prefs.language]);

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
