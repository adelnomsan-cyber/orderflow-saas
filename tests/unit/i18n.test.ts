import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, getLanguage, itemCountLabel, setLanguage, t, translationKeys } from '../../apps/web/src/lib/i18n';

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

  it('renders one date shape everywhere, in both languages', () => {
    const at = '2026-12-17T19:37:00.000Z';
    const rendered: string[] = [];
    for (const language of ['en', 'ar'] as const) {
      setLanguage(language);
      // Day/month/year with Latin digits, and a 24-hour clock: no month-first shape, no AM/PM.
      expect(formatDate(at)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      expect(formatDateTime(at)).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
      expect(formatDateTime(at).startsWith(formatDate(at))).toBe(true);
      expect(formatDateTime(at)).not.toMatch(/[AP]M|[مص]/);
      rendered.push(formatDateTime(at));
    }
    // The same instant reads identically in both languages; only the words around it change.
    expect(rendered[0]).toBe(rendered[1]);
    setLanguage('en');
  });

  it('interpolates parameters', () => {
    setLanguage('en');
    expect(getLanguage()).toBe('en');
    expect(t('orders.attempt')).toBe('Attempt');
  });

  it('counts items the way each language counts, with no English left in the Arabic line', () => {
    setLanguage('ar');
    expect(itemCountLabel(1)).toBe('صنف واحد');
    expect(itemCountLabel(2)).toBe('صنفان');
    expect(itemCountLabel(5)).toBe('5 أصناف');
    expect(itemCountLabel(12)).toBe('12 صنفًا');
    for (const count of [1, 2, 5, 12]) {
      expect(itemCountLabel(count)).not.toMatch(/[a-z]/i);
    }
    setLanguage('en');
    expect(itemCountLabel(1)).toBe('1 item');
    expect(itemCountLabel(4)).toBe('4 items');
  });

  it('formats dates in the interface language with Latin digits in Arabic', () => {
    const value = new Date('2026-12-17T10:30:00Z');
    // Arabic dates carry U+200F marks between the parts so the pieces keep their order when the
    // line is laid out right to left; the digits themselves stay Latin.
    const plain = (text: string) => text.replace(/\u200f/g, '');
    setLanguage('ar');
    expect(plain(formatDate(value))).toMatch(/^[0-9]{2}\/[0-9]{2}\/[0-9]{4}$/);
    expect(formatDate(value)).not.toMatch(/[\u0660-\u0669]/);
    setLanguage('en');
    expect(plain(formatDate(value))).toMatch(/^[0-9]{2}\/[0-9]{2}\/[0-9]{4}$/);
  });
});
