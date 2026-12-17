import { describe, expect, it } from 'vitest';
import { resolvePreferences } from '../../apps/web/src/lib/preferences-model';

/**
 * The disagreement case: a browser that cached one choice, an account that says the other.
 * The account wins, because the whole point of storing it on the user is that a change made
 * somewhere else reaches this device. The cache exists only to paint the first frame.
 */
describe('preference resolution', () => {
  it('lets the server win when the cache disagrees', () => {
    const cached = { theme: 'dark', language: 'ar' } as const;
    const server = { theme: 'light', language: 'en' } as const;
    expect(resolvePreferences(server, cached)).toEqual({ theme: 'light', language: 'en' });
  });

  it('wins in both directions, not just one', () => {
    const cached = { theme: 'light', language: 'en' } as const;
    const server = { theme: 'dark', language: 'ar' } as const;
    expect(resolvePreferences(server, cached)).toEqual({ theme: 'dark', language: 'ar' });
  });

  it('keeps the cached value for a key the account has never been given', () => {
    expect(resolvePreferences({ language: 'en' }, { theme: 'dark', language: 'ar' })).toEqual({
      theme: 'dark',
      language: 'en',
    });
    expect(resolvePreferences({}, { theme: 'dark', language: 'ar' })).toEqual({ theme: 'dark', language: 'ar' });
    expect(resolvePreferences(undefined, { theme: 'light', language: 'ar' })).toEqual({ theme: 'light', language: 'ar' });
  });

  it('ignores a stored value that is not a valid choice instead of trusting it', () => {
    const cached = { theme: 'dark', language: 'ar' } as const;
    expect(resolvePreferences({ theme: 'sepia' as never, language: 'fr' as never }, cached)).toEqual({
      theme: 'dark',
      language: 'ar',
    });
  });
});
