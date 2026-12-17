import type { Role } from '@orderflow/domain';

/** Everything a tenant-scoped service needs from the request, resolved by middleware. */
export interface TenantContext {
  readonly tenantId: string;
  readonly tenantCurrency: string;
  readonly actorId: string;
  readonly role: Role;
  readonly requestId: string;
}
