/**
 * Discount codes (P2, FR-10). The rules about what a code may do live in
 * `packages/domain/src/discounts.ts`; this service is the management surface: create a code,
 * list them, and change the things that are safe to change after the fact.
 *
 * What is deliberately not editable: the kind, the value, and the currency. A code's value is
 * what a customer was quoted, and an order keeps its own copy of the amount it was granted, so
 * editing the value in place would make the same code mean two things on two receipts. A wrong
 * value is a new code and a deactivated old one.
 */
import { assertCan, DomainError, isValidDiscountCode, normalizeDiscountCode, toMinor } from '@orderflow/domain';
import type { DiscountRecord, Page, Repositories } from '@orderflow/db';
import type { TenantContext } from '../../core/context';
import { writeAudit } from '../audit/audit-service';

export interface CreateDiscountInput {
  readonly code: string;
  readonly kind: 'PERCENTAGE' | 'FIXED_AMOUNT';
  readonly percent?: number;
  readonly amountMinor?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly minOrderMinor?: string;
  readonly usageLimit?: number;
  readonly perCustomerLimit?: number;
  readonly active?: boolean;
}

export interface UpdateDiscountInput {
  readonly active?: boolean;
  readonly endsAt?: string | null;
  readonly minOrderMinor?: string | null;
  readonly usageLimit?: number | null;
  readonly perCustomerLimit?: number | null;
}

export class DiscountService {
  async create(repos: Repositories, ctx: TenantContext, input: CreateDiscountInput): Promise<DiscountRecord> {
    assertCan(ctx.role, 'discounts.write');
    const code = input.code.trim();
    if (!isValidDiscountCode(code)) {
      throw new DomainError('VALIDATION_FAILED', 'A code is 2-32 characters: letters, digits, dash or underscore');
    }
    const startsAt = input.startsAt ? new Date(input.startsAt) : null;
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (startsAt && endsAt && endsAt <= startsAt) {
      throw new DomainError('VALIDATION_FAILED', 'endsAt must be after startsAt');
    }

    let percentBp: number | null = null;
    let amountMinor: bigint | null = null;
    if (input.kind === 'PERCENTAGE') {
      if (input.percent === undefined) throw new DomainError('VALIDATION_FAILED', 'A percentage discount needs percent');
      percentBp = Math.round(input.percent * 100);
      if (percentBp < 1 || percentBp > 10_000) {
        throw new DomainError('VALIDATION_FAILED', 'A percentage must be between 0.01% and 100%');
      }
    } else {
      if (input.amountMinor === undefined) {
        throw new DomainError('VALIDATION_FAILED', 'A fixed discount needs a positive amount');
      }
      amountMinor = toMinor(input.amountMinor);
      if (amountMinor <= 0n) throw new DomainError('VALIDATION_FAILED', 'A fixed discount needs a positive amount');
    }

    const created = await repos.discounts.create({
      tenantId: ctx.tenantId,
      code,
      normalizedCode: normalizeDiscountCode(code),
      kind: input.kind,
      percentBp,
      amountMinor,
      currency: ctx.tenantCurrency,
      startsAt,
      endsAt,
      minOrderMinor: input.minOrderMinor === undefined ? null : toMinor(input.minOrderMinor),
      usageLimit: input.usageLimit ?? null,
      perCustomerLimit: input.perCustomerLimit ?? null,
      active: input.active ?? true,
      createdById: ctx.actorId,
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'discount.create',
      entityType: 'discount',
      entityId: created.id,
      requestId: ctx.requestId,
      metadata: {
        code: created.code,
        kind: created.kind,
        percentBp: created.percentBp,
        amountMinor: created.amountMinor?.toString() ?? null,
      },
    });
    return created;
  }

  /** The management list: each code with how many live orders have used it. */
  async list(
    repos: Repositories,
    ctx: TenantContext,
    filter: { active?: boolean; limit: number; cursor?: string },
  ): Promise<Page<{ discount: DiscountRecord; usage: number }>> {
    assertCan(ctx.role, 'discounts.read');
    const page = await repos.discounts.list(ctx.tenantId, filter);
    const usage = await repos.discounts.usageForCodes(
      ctx.tenantId,
      page.items.map((discount) => discount.id),
    );
    return {
      items: page.items.map((discount) => ({ discount, usage: usage.get(discount.id) ?? 0 })),
      nextCursor: page.nextCursor,
    };
  }

  async update(repos: Repositories, ctx: TenantContext, id: string, input: UpdateDiscountInput): Promise<DiscountRecord> {
    assertCan(ctx.role, 'discounts.write');
    const existing = await repos.discounts.findById(ctx.tenantId, id);
    if (!existing) throw new DomainError('NOT_FOUND', 'Discount not found');
    const endsAt = input.endsAt === undefined ? undefined : input.endsAt === null ? null : new Date(input.endsAt);
    if (endsAt && existing.startsAt && endsAt <= existing.startsAt) {
      throw new DomainError('VALIDATION_FAILED', 'endsAt must be after the start of the discount');
    }
    const updated = await repos.discounts.update(ctx.tenantId, id, {
      ...(input.active === undefined ? {} : { active: input.active }),
      ...(endsAt === undefined ? {} : { endsAt }),
      ...(input.minOrderMinor === undefined
        ? {}
        : { minOrderMinor: input.minOrderMinor === null ? null : toMinor(input.minOrderMinor) }),
      ...(input.usageLimit === undefined ? {} : { usageLimit: input.usageLimit }),
      ...(input.perCustomerLimit === undefined ? {} : { perCustomerLimit: input.perCustomerLimit }),
    });
    await writeAudit(repos, {
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      action: 'discount.update',
      entityType: 'discount',
      entityId: id,
      requestId: ctx.requestId,
      metadata: { code: updated.code, active: updated.active },
    });
    return updated;
  }
}
