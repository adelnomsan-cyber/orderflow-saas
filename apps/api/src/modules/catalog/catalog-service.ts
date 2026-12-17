import { assertCan, notFound } from '@orderflow/domain';
import type { CategoryRecord, Page, ProductRecord, Repositories } from '@orderflow/db';
import { toMinor } from '@orderflow/domain';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';

/** Catalog module: categories and products (FR-03). SKU uniqueness is per tenant. */
export class CatalogService {
  createCategory(repos: Repositories, ctx: TenantContext, name: string): Promise<CategoryRecord> {
    assertCan(ctx.role, 'products.write');
    return repos.categories.create({ tenantId: ctx.tenantId, name: name.trim() });
  }

  listCategories(repos: Repositories, ctx: TenantContext): Promise<CategoryRecord[]> {
    return repos.categories.list(ctx.tenantId);
  }

  async createProduct(
    repos: Repositories,
    ctx: TenantContext,
    input: { sku: string; name: string; priceMinor: string; categoryId?: string },
  ): Promise<ProductRecord> {
    assertCan(ctx.role, 'products.write');
    const product = await repos.products.create({
      tenantId: ctx.tenantId,
      sku: input.sku.trim(),
      name: input.name.trim(),
      priceMinor: toMinor(input.priceMinor),
      categoryId: input.categoryId ?? null,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'product.create',
      entityType: 'product',
      entityId: product.id,
      requestId: ctx.requestId,
      metadata: { sku: product.sku, priceMinor: product.priceMinor.toString() },
    });
    return product;
  }

  listProducts(
    repos: Repositories,
    ctx: TenantContext,
    filter: { q?: string; categoryId?: string; includeArchived?: boolean; limit: number; cursor?: string },
  ): Promise<Page<ProductRecord>> {
    return repos.products.list(ctx.tenantId, filter);
  }

  async getProduct(repos: Repositories, ctx: TenantContext, id: string): Promise<ProductRecord> {
    const product = await repos.products.findById(ctx.tenantId, id);
    if (!product) throw notFound('Product not found');
    return product;
  }

  async updateProduct(
    repos: Repositories,
    ctx: TenantContext,
    id: string,
    patch: { name?: string; priceMinor?: string; categoryId?: string | null; active?: boolean },
  ): Promise<ProductRecord> {
    assertCan(ctx.role, 'products.write');
    await this.getProduct(repos, ctx, id);
    const product = await repos.products.update(ctx.tenantId, id, {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.priceMinor !== undefined ? { priceMinor: toMinor(patch.priceMinor) } : {}),
      ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'product.update',
      entityType: 'product',
      entityId: id,
      requestId: ctx.requestId,
      metadata: { patch },
    });
    return product;
  }

  /** Products referenced by orders are archived, never hard deleted (spec 04). */
  async archiveProduct(repos: Repositories, ctx: TenantContext, id: string): Promise<ProductRecord> {
    assertCan(ctx.role, 'products.write');
    await this.getProduct(repos, ctx, id);
    const product = await repos.products.update(ctx.tenantId, id, { active: false, archivedAt: new Date() });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'product.archive',
      entityType: 'product',
      entityId: id,
      requestId: ctx.requestId,
    });
    return product;
  }
}
