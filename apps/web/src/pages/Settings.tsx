import { useState } from 'react';
import { usePrefs } from '../lib/prefs';
import { LANGUAGES, t, type Language } from '../lib/i18n';
import { useSession } from '../lib/session';
import { Card, Section } from '../components/ui';

const THEMES = [
  { value: 'light' as const, key: 'settings.themeLight', icon: '☀️' },
  { value: 'dark' as const, key: 'settings.themeDark', icon: '🌙' },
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
                <span aria-hidden>{option.icon}</span>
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
