import { buildAuditEntry, type AuditAction } from '@orderflow/domain';
import type { Repositories } from '@orderflow/db';

export interface AuditInput {
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly action: AuditAction;
  readonly entityType: string;
  readonly entityId: string;
  readonly requestId: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Audit writes happen inside the caller's transaction, so a rolled-back business change
 * never leaves an audit row claiming it happened.
 */
export async function writeAudit(repos: Repositories, input: AuditInput): Promise<void> {
  const entry = buildAuditEntry(input);
  await repos.audit.append({
    tenantId: entry.tenantId,
    actorId: entry.actorId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    requestId: entry.requestId,
    metadata: entry.metadata,
  });
}
