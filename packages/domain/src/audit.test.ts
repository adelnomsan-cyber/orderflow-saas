import { describe, expect, it } from 'vitest';
import { buildAuditEntry, redact } from './audit';

describe('audit redaction (spec 09)', () => {
  it('strips secrets at any depth', () => {
    const redacted = redact({
      email: 'owner@example.com',
      password: 'hunter2',
      nested: { refreshToken: 'abc', card: { number: '4242424242424242', cvv: '123' } },
      list: [{ apiKey: 'k' }],
    });
    expect(redacted).toEqual({
      email: 'owner@example.com',
      password: '[redacted]',
      nested: { refreshToken: '[redacted]', card: '[redacted]' },
      list: [{ apiKey: '[redacted]' }],
    });
  });

  it('builds a tenant-scoped entry with a request id and timestamp', () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const entry = buildAuditEntry(
      {
        tenantId: 't1',
        actorId: 'u1',
        action: 'inventory.adjust',
        entityType: 'inventory',
        entityId: 'p1',
        requestId: 'req-1',
        metadata: { delta: 5, authorization: 'Bearer x' },
      },
      now,
    );
    expect(entry).toMatchObject({
      tenantId: 't1',
      actorId: 'u1',
      action: 'inventory.adjust',
      requestId: 'req-1',
      metadata: { delta: 5, authorization: '[redacted]' },
      timestamp: now,
    });
  });

  it('refuses an entry with no tenant', () => {
    expect(() =>
      buildAuditEntry({
        tenantId: '',
        actorId: null,
        action: 'auth.login',
        entityType: 'user',
        entityId: 'u1',
        requestId: 'r',
      }),
    ).toThrowError(/tenant-scoped/);
  });
});
