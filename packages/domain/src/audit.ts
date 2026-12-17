/**
 * Audit entries are append-only and redacted (spec 09): no passwords, tokens, card
 * data or full webhook payloads ever reach the log or the audit table.
 */
const SENSITIVE_KEY = /(password|passwd|secret|token|authorization|cookie|card|cvv|cvc|pan|iban|api[-_]?key)/i;
const REDACTED = '[redacted]';
const MAX_DEPTH = 6;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1);
  }
  return output;
}

export const AUDIT_ACTIONS = [
  'auth.register',
  'auth.login',
  'auth.login_failed',
  'auth.refresh',
  'auth.logout',
  'auth.password_reset',
  'tenant.create',
  'membership.invite',
  'membership.update',
  'product.create',
  'product.update',
  'product.archive',
  'customer.create',
  'customer.update',
  'inventory.adjust',
  'inventory.transfer',
  'order.create',
  'order.cancel',
  'order.process',
  'order.ship',
  'order.deliver',
  'order.discount.apply',
  'discount.create',
  'discount.update',
  'payment.create',
  'payment.capture',
  'payment.refund',
  'webhook.received',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntryInput {
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly action: AuditAction;
  readonly entityType: string;
  readonly entityId: string;
  readonly requestId: string;
  readonly metadata?: Record<string, unknown>;
}

export interface AuditEntry extends Omit<AuditEntryInput, 'metadata'> {
  readonly metadata: Record<string, unknown>;
  readonly timestamp: Date;
}

export function buildAuditEntry(input: AuditEntryInput, now: Date = new Date()): AuditEntry {
  if (!input.tenantId) throw new Error('audit entries are tenant-scoped');
  return {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    requestId: input.requestId,
    metadata: (redact(input.metadata ?? {}) as Record<string, unknown>) ?? {},
    timestamp: now,
  };
}
