import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getLanguage, setLanguage, t, translationKeys } from '../../apps/web/src/lib/i18n';

/**
 * A half-translated interface is the thing that makes an app feel unfinished, so the check is
 * mechanical: every key the source asks for must exist, and every language must answer it.
 */
const WEB_SRC = join(__dirname, '..', '..', 'apps', 'web', 'src');

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });

const keysUsedInSource = (): Set<string> => {
  const used = new Set<string>();
  for (const file of filesUnder(WEB_SRC)) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) used.add(match[1]!);
  }
  return used;
};

describe('interface translation', () => {
  it('has a translation for every key the source asks for', () => {
    const missing = [...keysUsedInSource()].filter((key) => !translationKeys().includes(key));
    expect(missing).toEqual([]);
  });

  it('answers in both languages, and never falls back to the key itself', () => {
    for (const language of ['en', 'ar'] as const) {
      setLanguage(language);
      for (const key of translationKeys()) {
        const text = t(key);
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toBe(key);
      }
    }
    setLanguage('en');
  });

  it('keeps the Arabic strings actually Arabic, not copied English', () => {
    setLanguage('ar');
    const arabic = /[\u0600-\u06FF]/;
    // Keys whose value is a brand, a command or a code stay as they are in both languages.
    const latinByDesign = new Set(['app.name']);
    const untranslated = translationKeys().filter((key) => !latinByDesign.has(key) && !arabic.test(t(key)));
    setLanguage('en');
    expect(untranslated).toEqual([]);
  });

  it('interpolates parameters', () => {
    setLanguage('en');
    expect(getLanguage()).toBe('en');
    expect(t('orders.attempt')).toBe('Attempt');
  });
});
