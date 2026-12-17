import { useState } from 'react';
import { usePrefs } from '../lib/prefs';
import { LANGUAGES, t, type Language } from '../lib/i18n';
import { useSession } from '../lib/session';
import { Card, Section } from '../components/ui';

/**
 * Theme icons are inline SVG on purpose: an emoji here renders as a missing-glyph box on any
 * platform whose font stack has no colour emoji, which is exactly what happened with the moon.
 * These use currentColor, so they follow the button's own text colour in both themes.
 */
function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

const THEMES = [
  { value: 'light' as const, key: 'settings.themeLight', Icon: SunIcon },
  { value: 'dark' as const, key: 'settings.themeDark', Icon: MoonIcon },
];

/**
 * Settings: appearance and language, plus who you are signed in as. Both choices apply the
 * moment they are tapped, and are saved to the account so another device picks them up.
 */
export function SettingsPage() {
  const { theme, language, setTheme, setLanguagePreference } = usePrefs();
  const { user, activeTenant, role } = useSession();
  const [saved, setSaved] = useState<string | null>(null);

  const flash = (message: string): void => {
    setSaved(message);
    setTimeout(() => setSaved(null), 1600);
  };

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-ink">{t('settings.title')}</h1>

      <Section title={t('settings.appearance')}>
        <Card className="space-y-3">
          <p className="text-sm font-medium text-ink">{t('settings.theme')}</p>
          <div className="grid grid-cols-2 gap-2">
            {THEMES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={theme === option.value}
                onClick={() => {
                  void setTheme(option.value);
                  flash(t('settings.saved'));
                }}
                className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium transition ${
                  theme === option.value
                    ? 'border-brand bg-brand-soft text-brand-strong'
                    : 'border-line bg-surface text-muted hover:bg-app'
                }`}
              >
                <option.Icon />
                {t(option.key)}
              </button>
            ))}
          </div>
        </Card>
      </Section>

      <Section title={t('settings.language')}>
        <Card className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {LANGUAGES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={language === option.value}
                onClick={() => {
                  void setLanguagePreference(option.value as Language);
                  flash(t('settings.saved'));
                }}
                className={`min-h-11 rounded-xl border px-3 text-sm font-medium transition ${
                  language === option.value
                    ? 'border-brand bg-brand-soft text-brand-strong'
                    : 'border-line bg-surface text-muted hover:bg-app'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted">{t('settings.languageHint')}</p>
        </Card>
      </Section>

      <Section title={t('settings.account')}>
        <Card className="space-y-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">{t('common.email')}</span>
            <span className="truncate font-medium text-ink">{user?.email}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">{t('settings.workspace')}</span>
            <span className="truncate font-medium text-ink">{activeTenant?.name}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">{t('common.role')}</span>
            <span className="font-medium text-ink">{role ? t(`role.${role}`) : '—'}</span>
          </div>
        </Card>
      </Section>

      {saved ? (
        <p className="text-center text-xs font-medium text-brand-strong" role="status">
          {saved}
        </p>
      ) : null}
    </div>
  );
}
