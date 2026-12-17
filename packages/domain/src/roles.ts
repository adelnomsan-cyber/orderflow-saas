/**
 * Role matrix and field-level allowlists, transcribed from spec section 02.
 * Permissions are enforced server-side; a hidden button is never enforcement.
 */
import { DomainError, forbidden } from './errors';

export const ROLES = ['OWNER', 'MANAGER', 'STAFF', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

export const CAPABILITIES = [
  'dashboard.read',
  'products.write',
  'customers.write',
  'orders.read',
  'orders.write',
  'orders.fulfill',
  'inventory.read',
  'inventory.write',
  'payments.read',
  'refunds.write',
  'reports.financial.read',
  'reports.export',
  'members.write',
  'settings.write',
  'discounts.read',
  'discounts.write',
  'audit.read',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const MATRIX: Record<Role, ReadonlySet<Capability>> = {
  OWNER: new Set(CAPABILITIES),
  MANAGER: new Set<Capability>([
    'dashboard.read',
    'products.write',
    'customers.write',
    'orders.read',
    'orders.write',
    'orders.fulfill',
    'inventory.read',
    'inventory.write',
    'payments.read',
    'refunds.write',
    'reports.financial.read',
    'reports.export',
    'audit.read',
    'discounts.read',
    'discounts.write',
  ]),
  STAFF: new Set<Capability>([
    'dashboard.read',
    'orders.read',
    'orders.write',
    'orders.fulfill',
    'inventory.read',
    'inventory.write',
  ]),
  VIEWER: new Set<Capability>(['dashboard.read', 'orders.read', 'inventory.read']),
};

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function can(role: Role, capability: Capability): boolean {
  return MATRIX[role].has(capability);
}

export function capabilitiesFor(role: Role): Capability[] {
  return CAPABILITIES.filter((capability) => MATRIX[role].has(capability));
}

export function assertCan(role: Role, capability: Capability): void {
  if (!can(role, capability)) throw forbidden(`Role ${role} cannot perform ${capability}`);
}

/** Viewer and staff never see payment secrets, financial aggregates or sensitive audit detail. */
export function canSeeFinancialFields(role: Role): boolean {
  return can(role, 'reports.financial.read');
}

export function canSeePaymentSecretFields(role: Role): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

/** Order response projection: the payment block is stripped for roles without payments.read. */
export function projectOrderFields<T extends Record<string, unknown>>(role: Role, order: T): T {
  if (canSeePaymentSecretFields(role)) return order;
  const { payments: _payments, ...rest } = order as Record<string, unknown>;
  return rest as T;
}

/**
 * Only owners change membership, and the last active owner can never be removed or
 * demoted (spec 02). Called inside the membership update transaction.
 */
export function assertOwnerChangeAllowed(input: {
  actorRole: Role;
  targetRole: Role;
  nextRole?: Role;
  activeOwnerCount: number;
}): void {
  if (input.actorRole !== 'OWNER') {
    throw forbidden('Only an owner may change membership');
  }
  const demotesOwner =
    input.targetRole === 'OWNER' && input.nextRole !== undefined && input.nextRole !== 'OWNER';
  const removesOwner = input.targetRole === 'OWNER' && input.nextRole === undefined;
  if ((demotesOwner || removesOwner) && input.activeOwnerCount <= 1) {
    throw new DomainError('LAST_OWNER', 'The last owner of an organization cannot be removed or demoted');
  }
}
