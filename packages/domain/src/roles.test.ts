import { describe, expect, it } from 'vitest';
import { DomainError } from './errors';
import {
  ROLES,
  assertCan,
  assertOwnerChangeAllowed,
  can,
  canSeeFinancialFields,
  canSeePaymentSecretFields,
  capabilitiesFor,
  projectOrderFields,
} from './roles';

describe('role matrix (spec section 02)', () => {
  it('lets every role read the dashboard', () => {
    for (const role of ROLES) expect(can(role, 'dashboard.read')).toBe(true);
  });

  it('keeps product and customer writes to owner and manager', () => {
    expect(can('OWNER', 'products.write')).toBe(true);
    expect(can('MANAGER', 'products.write')).toBe(true);
    expect(can('STAFF', 'products.write')).toBe(false);
    expect(can('VIEWER', 'products.write')).toBe(false);
    expect(can('STAFF', 'customers.write')).toBe(false);
  });

  it('lets staff create orders and adjust stock but not refund (AC-03)', () => {
    expect(can('STAFF', 'orders.write')).toBe(true);
    expect(can('STAFF', 'inventory.write')).toBe(true);
    expect(can('STAFF', 'refunds.write')).toBe(false);
    expect(can('STAFF', 'reports.financial.read')).toBe(false);
    expect(can('STAFF', 'members.write')).toBe(false);
  });

  it('stops a viewer from writing anything (AC-03)', () => {
    const writes = capabilitiesFor('VIEWER').filter((capability) => capability.endsWith('.write'));
    expect(writes).toEqual([]);
    expect(() => assertCan('VIEWER', 'orders.write')).toThrowError(DomainError);
    expect(() => assertCan('VIEWER', 'inventory.write')).toThrowError(/cannot perform/);
  });

  it('keeps invites, roles and settings to the owner only', () => {
    expect(can('OWNER', 'members.write')).toBe(true);
    for (const role of ['MANAGER', 'STAFF', 'VIEWER'] as const) {
      expect(can(role, 'members.write')).toBe(false);
      expect(can(role, 'settings.write')).toBe(false);
    }
  });

  it('shows the audit log to owner and manager only', () => {
    expect(can('OWNER', 'audit.read')).toBe(true);
    expect(can('MANAGER', 'audit.read')).toBe(true);
    expect(can('STAFF', 'audit.read')).toBe(false);
  });

  it('hides financial and payment fields from staff and viewer', () => {
    expect(canSeeFinancialFields('MANAGER')).toBe(true);
    expect(canSeeFinancialFields('STAFF')).toBe(false);
    expect(canSeePaymentSecretFields('STAFF')).toBe(false);
    const order = { id: 'o1', total: '1000', payments: [{ provider: 'mock' }] };
    expect(projectOrderFields('STAFF', order)).toEqual({ id: 'o1', total: '1000' });
    expect(projectOrderFields('OWNER', order)).toEqual(order);
  });

  it('blocks removing or demoting the last owner (AC-03)', () => {
    expect(() =>
      assertOwnerChangeAllowed({ actorRole: 'OWNER', targetRole: 'OWNER', activeOwnerCount: 1 }),
    ).toThrowError(DomainError);
    expect(() =>
      assertOwnerChangeAllowed({ actorRole: 'OWNER', targetRole: 'OWNER', activeOwnerCount: 2 }),
    ).not.toThrow();
    expect(() =>
      assertOwnerChangeAllowed({ actorRole: 'OWNER', targetRole: 'OWNER', nextRole: 'MANAGER', activeOwnerCount: 1 }),
    ).toThrowError(/last owner/);
    expect(() =>
      assertOwnerChangeAllowed({ actorRole: 'OWNER', targetRole: 'OWNER', nextRole: 'MANAGER', activeOwnerCount: 2 }),
    ).not.toThrow();
    expect(() =>
      assertOwnerChangeAllowed({ actorRole: 'MANAGER', targetRole: 'STAFF', nextRole: 'VIEWER', activeOwnerCount: 3 }),
    ).toThrowError(/Only an owner/);
  });
});
