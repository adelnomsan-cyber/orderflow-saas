import { assertCan, notFound } from '@orderflow/domain';
import type { CustomerRecord, Page, Repositories } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';

/** Customers (FR-03). Personal data is minimised: no free-form notes, no order history in the row. */
export class CustomerService {
  async create(
    repos: Repositories,
    ctx: TenantContext,
    input: { name: string; email?: string; phone?: string; line1?: string; city?: string; country?: string },
  ): Promise<CustomerRecord> {
    assertCan(ctx.role, 'customers.write');
    const customer = await repos.customers.create({
      tenantId: ctx.tenantId,
      name: input.name.trim(),
      email: input.email ?? null,
      phone: input.phone ?? null,
      line1: input.line1 ?? null,
      city: input.city ?? null,
      country: input.country ?? null,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'customer.create',
      entityType: 'customer',
      entityId: customer.id,
      requestId: ctx.requestId,
    });
    return customer;
  }

  list(
    repos: Repositories,
    ctx: TenantContext,
    filter: { q?: string; limit: number; cursor?: string },
  ): Promise<Page<CustomerRecord>> {
    return repos.customers.list(ctx.tenantId, filter);
  }

  async get(repos: Repositories, ctx: TenantContext, id: string): Promise<CustomerRecord> {
    const customer = await repos.customers.findById(ctx.tenantId, id);
    if (!customer) throw notFound('Customer not found');
    return customer;
  }

  async update(
    repos: Repositories,
    ctx: TenantContext,
    id: string,
    patch: { name?: string; email?: string; phone?: string; line1?: string; city?: string; country?: string },
  ): Promise<CustomerRecord> {
    assertCan(ctx.role, 'customers.write');
    await this.get(repos, ctx, id);
    const customer = await repos.customers.update(ctx.tenantId, id, patch);
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'customer.update',
      entityType: 'customer',
      entityId: id,
      requestId: ctx.requestId,
      metadata: { fields: Object.keys(patch) },
    });
    return customer;
  }
}
