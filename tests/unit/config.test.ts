import { describe, expect, it } from 'vitest';
import { listInventoryQuery, listProductsQuery } from '@orderflow/contracts';
import { loadConfig } from '../../apps/api/src/config/env';

const base = { NODE_ENV: 'development', STORE: 'memory' } as NodeJS.ProcessEnv;
const production = { ...base, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40) } as NodeJS.ProcessEnv;

describe('boolean configuration', () => {
  it('reads the literal string "false" as false', () => {
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: 'false' }).exposeDevTokens).toBe(false);
  });

  it('starts in production when EXPOSE_DEV_TOKENS is "false", which is what compose sets', () => {
    expect(loadConfig({ ...production, EXPOSE_DEV_TOKENS: 'false' }).exposeDevTokens).toBe(false);
  });

  it('still refuses dev tokens in production when they are actually on', () => {
    expect(() => loadConfig({ ...production, EXPOSE_DEV_TOKENS: 'true' })).toThrow(/must be off in production/);
  });

  it('accepts the true and false spellings, and defaults when unset or empty', () => {
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: 'true' }).exposeDevTokens).toBe(true);
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: 'TRUE' }).exposeDevTokens).toBe(true);
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: '1' }).exposeDevTokens).toBe(true);
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: ' false ' }).exposeDevTokens).toBe(false);
    expect(loadConfig({ ...base, EXPOSE_DEV_TOKENS: '' }).exposeDevTokens).toBe(false);
    expect(loadConfig({ ...base }).exposeDevTokens).toBe(false);
  });

  it('rejects a value that is not a boolean instead of guessing', () => {
    expect(() => loadConfig({ ...base, EXPOSE_DEV_TOKENS: 'yes please' })).toThrow(/expected a boolean/);
  });

  it('applies the same rule to query flags', () => {
    expect(listProductsQuery.parse({ includeArchived: 'false' }).includeArchived).toBe(false);
    expect(listProductsQuery.parse({ includeArchived: 'true' }).includeArchived).toBe(true);
    expect(listProductsQuery.parse({}).includeArchived).toBeUndefined();
    expect(listInventoryQuery.parse({ lowStock: 'false' }).lowStock).toBe(false);
    expect(() => listProductsQuery.parse({ includeArchived: 'maybe' })).toThrow();
  });
});
