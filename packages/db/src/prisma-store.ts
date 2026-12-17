/**
 * PostgreSQL store: the production adapter behind the same repository interfaces as the
 * in-memory store.
 *
 * NOTE ON VERIFICATION: this file typechecks against the generated Prisma client, but the
 * environment it was written in has no PostgreSQL server, so it has never been executed.
 * Treat it as unverified until `npm run db:migrate && npm run test:integration -- --store=postgres`
 * has run against a real database. The in-memory store is what the test suite exercises.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { buildPage, conflict, decodeCursor, notFound } from '@orderflow/domain';
import type {
  MfaRecord,
  RecoveryCodeRecord,
  AuditRecord,
  CategoryRecord,
  CustomerRecord,
  DiscountRecord,
  DiscountRedemptionRecord,
  IdempotencyRecord,
  InvitationRecord,
  InventoryRecord,
  MembershipRecord,
  NotificationRecord,
  OrderRecord,
  OutboxRecord,
  PaymentRecord,
  ProductRecord,
  RefundRecord,
  ReservationRecord,
  SessionRecord,
  ShipmentRecord,
  StockMovementRecord,
  TenantRecord,
  UserRecord,
  UserTokenRecord,
  WarehouseRecord,
  WebhookEventRecord,
} from './records';
import type { Page, Repositories, Store, TransactionOptions } from './repositories';

type Db = PrismaClient | Prisma.TransactionClient;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

const pageOf = <T extends { createdAt: Date; id: string }>(rows: T[], limit: number): Page<T> =>
  buildPage(rows, limit);

const cursorWhere = (cursor?: string) => {
  if (!cursor) return {};
  const decoded = decodeCursor(cursor);
  const at = new Date(decoded.createdAt);
  return { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: decoded.id } }] };
};

export class PrismaStore implements Store {
  readonly repos: Repositories;
  private readonly client: PrismaClient;

  constructor(databaseUrl: string, options: { poolMax?: number } = {}) {
    // node-postgres defaults to 10 connections. That default is the ceiling the load baseline
    // runs into on a small host, so it is configurable (DATABASE_POOL_MAX).
    this.client = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl, ...(options.poolMax ? { max: options.poolMax } : {}) }),
    });
    this.repos = buildRepositories(this.client);
  }

  /**
   * Interactive transaction. Inventory rows are locked with SELECT ... FOR UPDATE inside
   * findRows, in the deterministic (warehouse, product) order the domain produces, which is
   * what makes the last-unit race resolve to one winner.
   */
  async transaction<T>(fn: (repos: Repositories) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return this.client.$transaction(
      async (tx) => {
        // Transaction-local settings: a pooled connection cannot carry one tenant's context
        // into the next request. Default deny - no setting means no rows.
        await tx.$executeRaw(Prisma.sql`SELECT set_config('app.tenant_id', ${options.tenantId ?? ''}, true)::text`);
        await tx.$executeRaw(Prisma.sql`SELECT set_config('app.system', ${options.system ? 'on' : ''}, true)::text`);
        return fn(buildRepositories(tx));
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 15_000,
        maxWait: 5_000,
      },
    );
  }

  async close(): Promise<void> {
    await this.client.$disconnect();
  }
}

export const createPrismaStore = (databaseUrl: string, options: { poolMax?: number } = {}): PrismaStore =>
  new PrismaStore(databaseUrl, options);

function buildRepositories(db: Db): Repositories {
  const users: Repositories['users'] = {
    async create(input) {
      try {
        return (await db.user.create({ data: input })) as UserRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('An account with this email already exists');
        throw error;
      }
    },
    findById: (id) => db.user.findUnique({ where: { id } }) as Promise<UserRecord | null>,
    findByNormalizedEmail: (normalizedEmail) =>
      db.user.findUnique({ where: { normalizedEmail } }) as Promise<UserRecord | null>,
    async update(id, patch) {
      const user = await db.user.findUnique({ where: { id } });
      if (!user) throw notFound('User not found');
      // Preferences are merged, not replaced, so a client that only knows about the theme cannot
      // drop the language it has never heard of.
      const { preferences, ...rest } = patch;
      const data =
        preferences === undefined
          ? rest
          : {
              ...rest,
              // Prisma types JSON as an input union; the value here is always a plain object.
              preferences: {
                ...(user.preferences as Record<string, unknown>),
                ...preferences,
              } as Prisma.InputJsonValue,
            };
      return (await db.user.update({ where: { id }, data })) as UserRecord;
    },
  };

  const sessions: Repositories['sessions'] = {
    create: (input) => db.session.create({ data: input }) as Promise<SessionRecord>,
    findByTokenHash: (tokenHash) => db.session.findUnique({ where: { tokenHash } }) as Promise<SessionRecord | null>,
    findById: (id) => db.session.findUnique({ where: { id } }) as Promise<SessionRecord | null>,
    async revoke(id, replacedById = null) {
      await db.session.update({ where: { id }, data: { revokedAt: new Date(), replacedById } });
    },
    async revokeFamily(familyId) {
      const result = await db.session.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return result.count;
    },
    async revokeAllForUser(userId) {
      const result = await db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      return result.count;
    },
  };

  const tokens: Repositories['tokens'] = {
    create: (input) => db.userToken.create({ data: input }) as Promise<UserTokenRecord>,
    findValid: (kind, tokenHash) =>
      db.userToken.findFirst({
        where: { kind, tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
      }) as Promise<UserTokenRecord | null>,
    async markUsed(id) {
      await db.userToken.update({ where: { id }, data: { usedAt: new Date() } });
    },
  };

  const tenants: Repositories['tenants'] = {
    async create(input) {
      try {
        return (await db.tenant.create({ data: input })) as TenantRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('That workspace slug is already taken');
        throw error;
      }
    },
    findById: (id) => db.tenant.findUnique({ where: { id } }) as Promise<TenantRecord | null>,
    findBySlug: (slug) => db.tenant.findUnique({ where: { slug } }) as Promise<TenantRecord | null>,
    async listForUser(userId) {
      const memberships = await db.membership.findMany({
        where: { userId, status: 'ACTIVE' },
        include: { tenant: true },
        orderBy: { createdAt: 'asc' },
      });
      return memberships.map((membership) => membership.tenant) as TenantRecord[];
    },
  };

  const memberships: Repositories['memberships'] = {
    async create(input) {
      try {
        return (await db.membership.create({ data: input })) as MembershipRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('This user is already a member of the organization');
        throw error;
      }
    },
    find: (tenantId, userId) =>
      db.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } } }) as Promise<MembershipRecord | null>,
    findById: (id) => db.membership.findUnique({ where: { id } }) as Promise<MembershipRecord | null>,
    listByTenant: (tenantId) =>
      db.membership.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } }) as Promise<MembershipRecord[]>,
    listByUser: (userId) => db.membership.findMany({ where: { userId } }) as Promise<MembershipRecord[]>,
    update: (id, patch) => db.membership.update({ where: { id }, data: patch }) as Promise<MembershipRecord>,
    async countActiveOwners(tenantId) {
      return db.membership.count({ where: { tenantId, role: 'OWNER', status: 'ACTIVE' } });
    },
  };

  const invitations: Repositories['invitations'] = {
    create: (input) => db.invitation.create({ data: input }) as Promise<InvitationRecord>,
    findByTokenHash: (tokenHash) =>
      db.invitation.findUnique({ where: { tokenHash } }) as Promise<InvitationRecord | null>,
    async markUsed(id) {
      await db.invitation.update({ where: { id }, data: { usedAt: new Date() } });
    },
    listByTenant: (tenantId) =>
      db.invitation.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } }) as Promise<InvitationRecord[]>,
  };

  const categories: Repositories['categories'] = {
    async create(input) {
      try {
        return (await db.category.create({ data: input })) as CategoryRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A category with this name already exists');
        throw error;
      }
    },
    findById: async (tenantId, id) => {
      const category = await db.category.findFirst({ where: { id, tenantId } });
      return category as CategoryRecord | null;
    },
    list: (tenantId) => db.category.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }) as Promise<CategoryRecord[]>,
  };

  const products: Repositories['products'] = {
    async create(input) {
      try {
        return (await db.product.create({ data: input })) as ProductRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('SKU already exists in this organization', { sku: input.sku });
        throw error;
      }
    },
    findById: async (tenantId, id) => {
      const product = await db.product.findFirst({ where: { id, tenantId } });
      return product as ProductRecord | null;
    },
    findBySku: async (tenantId, sku) => {
      const product = await db.product.findFirst({ where: { tenantId, sku } });
      return product as ProductRecord | null;
    },
    async list(tenantId, filter) {
      const rows = (await db.product.findMany({
        where: {
          tenantId,
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
          ...(filter.q
            ? {
                OR: [
                  { name: { contains: filter.q, mode: 'insensitive' } },
                  { sku: { contains: filter.q, mode: 'insensitive' } },
                ],
              }
            : {}),
          ...cursorWhere(filter.cursor),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      })) as ProductRecord[];
      return pageOf(rows, filter.limit);
    },
    update: (tenantId, id, patch) =>
      db.product.update({ where: { id }, data: patch }) as Promise<ProductRecord>,
  };

  const warehouses: Repositories['warehouses'] = {
    async create(input) {
      if (input.isDefault) {
        await db.warehouse.updateMany({ where: { tenantId: input.tenantId }, data: { isDefault: false } });
      }
      try {
        return (await db.warehouse.create({ data: input })) as WarehouseRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('Warehouse code already exists in this organization');
        throw error;
      }
    },
    findById: async (tenantId, id) => {
      const warehouse = await db.warehouse.findFirst({ where: { id, tenantId } });
      return warehouse as WarehouseRecord | null;
    },
    findDefault: async (tenantId) => {
      const warehouse = await db.warehouse.findFirst({ where: { tenantId, isDefault: true } });
      return warehouse as WarehouseRecord | null;
    },
    list: (tenantId) =>
      db.warehouse.findMany({ where: { tenantId }, orderBy: { code: 'asc' } }) as Promise<WarehouseRecord[]>,
  };

  const inventory: Repositories['inventory'] = {
    async findRows(tenantId, keys) {
      if (keys.length === 0) return [];
      const productIds = keys.map((key) => key.productId);
      const warehouseIds = keys.map((key) => key.warehouseId);
      // Lock the rows in a deterministic order so two concurrent orders cannot deadlock and
      // cannot both read the same availability.
      await db.$queryRaw(Prisma.sql`
        SELECT product_id FROM inventory
        WHERE tenant_id = ${tenantId}::uuid
          AND product_id = ANY(ARRAY[${Prisma.join(productIds)}]::uuid[])
          AND warehouse_id = ANY(ARRAY[${Prisma.join(warehouseIds)}]::uuid[])
        ORDER BY warehouse_id, product_id
        FOR UPDATE
      `);
      const rows = (await db.inventory.findMany({
        where: {
          tenantId,
          productId: { in: productIds },
          warehouseId: { in: warehouseIds },
        },
        orderBy: [{ warehouseId: 'asc' }, { productId: 'asc' }],
      })) as InventoryRecord[];
      return rows;
    },
    async list(tenantId, filter) {
      const rows = (await db.inventory.findMany({
        where: {
          tenantId,
          ...(filter.productId ? { productId: filter.productId } : {}),
        },
        orderBy: [{ updatedAt: 'desc' }, { productId: 'desc' }],
        take: filter.limit + 1,
        ...(filter.cursor
          ? {
              cursor: { tenantId_warehouseId_productId: undefined },
            }
          : {}),
      })) as InventoryRecord[];
      // The composite primary key has no created_at, so the cursor is applied in memory over
      // the ordered page; the page size stays bounded by the limit.
      const filtered = filter.cursor
        ? rows.filter((row) => {
            const decoded = decodeCursor(filter.cursor as string);
            const at = new Date(decoded.createdAt).getTime();
            return row.updatedAt.getTime() < at || (row.updatedAt.getTime() === at && row.productId < decoded.id);
          })
        : rows;
      const lowStock = filter.lowStock
        ? filtered.filter((row) => row.onHand - row.reserved <= 5)
        : filtered;
      const page = lowStock.slice(0, filter.limit);
      const last = page[page.length - 1];
      return {
        items: page,
        nextCursor:
          lowStock.length > filter.limit && last
            ? Buffer.from(JSON.stringify([last.updatedAt.toISOString(), last.productId])).toString('base64url')
            : null,
      };
    },
    async save(record) {
      return (await db.inventory.upsert({
        where: {
          tenantId_warehouseId_productId: {
            tenantId: record.tenantId,
            warehouseId: record.warehouseId,
            productId: record.productId,
          },
        },
        create: record,
        update: { onHand: record.onHand, reserved: record.reserved },
      })) as InventoryRecord;
    },
  };

  const movements: Repositories['movements'] = {
    append: (input) => db.stockMovement.create({ data: input }) as Promise<StockMovementRecord>,
    listByProduct: (tenantId, productId, limit) =>
      db.stockMovement.findMany({
        where: { tenantId, productId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }) as Promise<StockMovementRecord[]>,
  };

  const reservations: Repositories['reservations'] = {
    async createMany(inputs) {
      const created: ReservationRecord[] = [];
      for (const input of inputs) {
        created.push((await db.stockReservation.create({ data: { ...input, state: 'ACTIVE' } })) as ReservationRecord);
      }
      return created;
    },
    listForOrder: (tenantId, orderId) =>
      db.stockReservation.findMany({ where: { tenantId, orderId } }) as Promise<ReservationRecord[]>,
    update: (id, patch) =>
      db.stockReservation.update({ where: { id }, data: patch }) as Promise<ReservationRecord>,
    listDue: (now, limit) =>
      db.stockReservation.findMany({
        where: { state: 'ACTIVE', expiresAt: { lte: now } },
        orderBy: { expiresAt: 'asc' },
        take: limit,
      }) as Promise<ReservationRecord[]>,
  };

  const customers: Repositories['customers'] = {
    create: (input) => db.customer.create({ data: input }) as Promise<CustomerRecord>,
    findById: async (tenantId, id) => {
      const customer = await db.customer.findFirst({ where: { id, tenantId } });
      return customer as CustomerRecord | null;
    },
    async list(tenantId, filter) {
      const rows = (await db.customer.findMany({
        where: {
          tenantId,
          ...(filter.q
            ? {
                OR: [
                  { name: { contains: filter.q, mode: 'insensitive' } },
                  { email: { contains: filter.q, mode: 'insensitive' } },
                ],
              }
            : {}),
          ...cursorWhere(filter.cursor),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      })) as CustomerRecord[];
      return pageOf(rows, filter.limit);
    },
    update: (tenantId, id, patch) => db.customer.update({ where: { id }, data: patch }) as Promise<CustomerRecord>,
  };

  const orders: Repositories['orders'] = {
    async create(input) {
      // Serialize order numbering per tenant with a transaction-scoped advisory lock.
      await db.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${input.order.tenantId}))::text AS locked`);
      const aggregate = await db.order.aggregate({ where: { tenantId: input.order.tenantId }, _max: { number: true } });
      const number = (aggregate._max.number ?? 0) + 1;
      const created = await db.order.create({ data: { ...input.order, number, version: 0 } });
      await db.orderItem.createMany({
        data: input.items.map((item) => ({ ...item, tenantId: input.order.tenantId, orderId: created.id })),
      });
      const items = await db.orderItem.findMany({ where: { orderId: created.id } });
      return { ...created, items } as OrderRecord;
    },
    findById: async (tenantId, id) => {
      const order = await db.order.findFirst({ where: { id, tenantId }, include: { items: true } });
      return order as OrderRecord | null;
    },
    async list(tenantId, filter) {
      const rows = (await db.order.findMany({
        where: {
          tenantId,
          ...(filter.state ? { state: filter.state } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          ...(filter.from || filter.to
            ? { createdAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } }
            : {}),
          ...cursorWhere(filter.cursor),
        },
        include: { items: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      })) as OrderRecord[];
      return pageOf(rows, filter.limit);
    },
    async update(tenantId, id, patch) {
      const order = await db.order.findFirst({ where: { id, tenantId } });
      if (!order) throw notFound('Order not found');
      return (await db.order.update({ where: { id }, data: patch, include: { items: true } })) as OrderRecord;
    },
  };

  const payments: Repositories['payments'] = {
    async create(input) {
      try {
        return (await db.payment.create({ data: input })) as PaymentRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('This order already has an active payment attempt');
        throw error;
      }
    },
    findById: async (tenantId, id) => {
      const payment = await db.payment.findFirst({ where: { id, tenantId } });
      return payment as PaymentRecord | null;
    },
    findByExternalId: (provider, providerAccount, externalId) =>
      db.payment.findUnique({
        where: { provider_providerAccount_externalId: { provider, providerAccount, externalId } },
      }) as Promise<PaymentRecord | null>,
    listByOrder: (tenantId, orderId) =>
      db.payment.findMany({ where: { tenantId, orderId }, orderBy: { attemptNo: 'asc' } }) as Promise<PaymentRecord[]>,
    findActiveByOrder: async (tenantId, orderId) => {
      const payment = await db.payment.findFirst({
        where: { tenantId, orderId, status: { in: ['PENDING', 'REQUIRES_ACTION'] } },
      });
      return payment as PaymentRecord | null;
    },
    async update(tenantId, id, patch) {
      const payment = await db.payment.findFirst({ where: { id, tenantId } });
      if (!payment) throw notFound('Payment not found');
      return (await db.payment.update({ where: { id }, data: patch })) as PaymentRecord;
    },
  };

  const mfa: Repositories['mfa'] = {
    findByUser: (userId) => db.userMfa.findUnique({ where: { userId } }) as Promise<MfaRecord | null>,
    upsert: (userId, secretCiphertext) =>
      db.userMfa.upsert({
        where: { userId },
        create: { userId, secretCiphertext },
        update: { secretCiphertext, confirmedAt: null },
      }) as Promise<MfaRecord>,
    confirm: (userId) =>
      db.userMfa.update({ where: { userId }, data: { confirmedAt: new Date() } }) as Promise<MfaRecord>,
    delete: async (userId) => {
      await db.userMfa.deleteMany({ where: { userId } });
    },
  };

  const recoveryCodes: Repositories['recoveryCodes'] = {
    replaceAll: async (userId, codeHashes) => {
      await db.mfaRecoveryCode.deleteMany({ where: { userId } });
      if (codeHashes.length === 0) return;
      await db.mfaRecoveryCode.createMany({ data: codeHashes.map((codeHash) => ({ userId, codeHash })) });
    },
    listByUser: (userId) =>
      db.mfaRecoveryCode.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }) as Promise<RecoveryCodeRecord[]>,
    markUsed: async (id) => {
      await db.mfaRecoveryCode.update({ where: { id }, data: { usedAt: new Date() } });
    },
  };

  const refunds: Repositories['refunds'] = {
    create: (input) => db.refund.create({ data: input }) as Promise<RefundRecord>,
    findById: async (tenantId, id) => {
      const refund = await db.refund.findFirst({ where: { id, tenantId } });
      return refund as RefundRecord | null;
    },
    listByPayment: (tenantId, paymentId) =>
      db.refund.findMany({ where: { tenantId, paymentId }, orderBy: { createdAt: 'desc' } }) as Promise<RefundRecord[]>,
    async update(tenantId, id, patch) {
      const refund = await db.refund.findFirst({ where: { id, tenantId } });
      if (!refund) throw notFound('Refund not found');
      return (await db.refund.update({ where: { id }, data: patch })) as RefundRecord;
    },
  };

  /**
   * Reporting aggregates. Each of these is one query against an indexed tenant column rather than
   * a page of orders plus a query per order, which is what the first version of the sales report
   * did. The order date, not the payment date, defines the period: a payment belongs to the order
   * that was placed in the window, so a retry or a late capture cannot move revenue between
   * periods.
   */
  const discounts: Repositories['discounts'] = {
    async create(input) {
      try {
        return (await db.discount.create({ data: input })) as DiscountRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('That discount code already exists');
        throw error;
      }
    },
    findById: (tenantId, id) => db.discount.findUnique({ where: { tenantId_id: { tenantId, id } } }) as Promise<DiscountRecord | null>,
    findByCode: (tenantId, normalizedCode) =>
      db.discount.findUnique({ where: { tenantId_normalizedCode: { tenantId, normalizedCode } } }) as Promise<DiscountRecord | null>,
    async lockByCode(tenantId, normalizedCode) {
      // FOR UPDATE: the usage-limit check and the redemption that follows it must not interleave
      // with another order using the same code, or the last use can be sold twice.
      const rows = await db.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM discounts WHERE tenant_id = ${tenantId}::uuid AND normalized_code = ${normalizedCode} FOR UPDATE`,
      );
      const id = rows[0]?.id;
      if (!id) return null;
      return db.discount.findUnique({ where: { tenantId_id: { tenantId, id } } }) as Promise<DiscountRecord | null>;
    },
    async list(tenantId, filter) {
      const rows = (await db.discount.findMany({
        where: { tenantId, ...(filter.active === undefined ? {} : { active: filter.active }), ...cursorWhere(filter.cursor) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      })) as DiscountRecord[];
      return pageOf(rows, filter.limit);
    },
    async update(tenantId, id, patch) {
      const existing = await db.discount.findUnique({ where: { tenantId_id: { tenantId, id } } });
      if (!existing) throw notFound('Discount not found');
      return (await db.discount.update({ where: { tenantId_id: { tenantId, id } }, data: patch })) as DiscountRecord;
    },
    async usage(tenantId, discountId) {
      const rows = await db.$queryRaw<{ customer_id: string; redemptions: bigint | number }[]>(
        Prisma.sql`
          SELECT r.customer_id, COUNT(*)::bigint AS redemptions
          FROM discount_redemptions r
          JOIN orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
          WHERE r.tenant_id = ${tenantId}::uuid
            AND r.discount_id = ${discountId}::uuid
            AND o.state NOT IN ('CANCELLED', 'EXPIRED')
          GROUP BY r.customer_id
        `,
      );
      const byCustomer = new Map<string, number>();
      let total = 0;
      for (const row of rows) {
        const count = Number(row.redemptions);
        byCustomer.set(row.customer_id, count);
        total += count;
      }
      return { total, byCustomer };
    },
    redeem: (input) => db.discountRedemption.create({ data: input }) as Promise<DiscountRedemptionRecord>,
    redemptionForOrder: (tenantId, orderId) =>
      db.discountRedemption.findUnique({ where: { tenantId_orderId: { tenantId, orderId } } }) as Promise<DiscountRedemptionRecord | null>,
    async usageForCodes(tenantId, discountIds) {
      const counts = new Map<string, number>();
      if (discountIds.length === 0) return counts;
      for (const id of discountIds) counts.set(id, 0);
      const rows = await db.$queryRaw<{ discount_id: string; redemptions: bigint | number }[]>(
        Prisma.sql`
          SELECT r.discount_id, COUNT(*)::bigint AS redemptions
          FROM discount_redemptions r
          JOIN orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
          WHERE r.tenant_id = ${tenantId}::uuid
            AND r.discount_id = ANY(${Prisma.sql`ARRAY[${Prisma.join(discountIds.map((id) => Prisma.sql`${id}::uuid`))}]`})
            AND o.state NOT IN ('CANCELLED', 'EXPIRED')
          GROUP BY r.discount_id
        `,
      );
      for (const row of rows) counts.set(row.discount_id, Number(row.redemptions));
      return counts;
    },
  };

  const reporting: Repositories['reporting'] = {
    async capturedPayments(tenantId, from, to) {
      const rows = await db.payment.findMany({
        where: { tenantId, status: 'CAPTURED', order: { tenantId, createdAt: { gte: from, lt: to } } },
        select: {
          id: true,
          orderId: true,
          amountMinor: true,
          createdAt: true,
          order: { select: { customerId: true } },
        },
      });
      return rows.map((row) => ({
        paymentId: row.id,
        orderId: row.orderId,
        customerId: row.order.customerId,
        amountMinor: row.amountMinor,
        createdAt: row.createdAt,
      }));
    },
    async succeededRefunds(tenantId, from, to) {
      const rows = await db.refund.findMany({
        where: {
          tenantId,
          status: 'SUCCEEDED',
          payment: { tenantId, order: { tenantId, createdAt: { gte: from, lt: to } } },
        },
        select: { paymentId: true, amountMinor: true, payment: { select: { createdAt: true } } },
      });
      return rows.map((row) => ({
        paymentId: row.paymentId,
        amountMinor: row.amountMinor,
        createdAt: row.payment.createdAt,
      }));
    },
    async paidOrders(tenantId, from, to) {
      const rows = await db.order.findMany({
        where: {
          tenantId,
          createdAt: { gte: from, lt: to },
          payments: { some: { tenantId, status: 'CAPTURED' } },
        },
        select: {
          id: true,
          customerId: true,
          discountMinor: true,
          items: {
            select: { productId: true, quantity: true, skuSnapshot: true, nameSnapshot: true, lineTotalMinor: true },
          },
        },
      });
      return rows.map((row) => ({
        orderId: row.id,
        customerId: row.customerId,
        discountMinor: row.discountMinor,
        items: row.items.map((item) => ({
          productId: item.productId,
          sku: item.skuSnapshot,
          name: item.nameSnapshot,
          quantity: item.quantity,
          revenueMinor: item.lineTotalMinor,
        })),
      }));
    },
    async inventoryValue(tenantId) {
      // on_hand - reserved <= 5 is column arithmetic, which Prisma's typed filters cannot express,
      // so this one is raw. The tenant predicate is explicit as well as covered by row level
      // security: a report must not depend on the caller having set the session context.
      const rows = await db.$queryRaw<{ units: bigint | number; value: bigint | number; low_stock: bigint | number }[]>(
        Prisma.sql`
          SELECT
            COALESCE(SUM(i.on_hand), 0)::bigint AS units,
            COALESCE(SUM(i.on_hand * p.price_minor), 0)::bigint AS value,
            COUNT(*) FILTER (WHERE i.on_hand - i.reserved <= 5)::bigint AS low_stock
          FROM inventory i
          JOIN products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
          WHERE i.tenant_id = ${tenantId}::uuid
        `,
      );
      const row = rows[0] ?? { units: 0n, value: 0n, low_stock: 0n };
      return {
        units: Number(row.units),
        valueMinor: BigInt(row.value),
        lowStockCount: Number(row.low_stock),
      };
    },
  };

  const shipments: Repositories['shipments'] = {
    async create(input) {
      try {
        return (await db.shipment.create({ data: input })) as ShipmentRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('This order already has a shipment');
        throw error;
      }
    },
    findByOrder: async (tenantId, orderId) => {
      const shipment = await db.shipment.findFirst({ where: { tenantId, orderId } });
      return shipment as ShipmentRecord | null;
    },
    update: (tenantId, id, patch) => db.shipment.update({ where: { id }, data: patch }) as Promise<ShipmentRecord>,
  };

  const webhooks: Repositories['webhooks'] = {
    async record(input) {
      try {
        const record = (await db.webhookEvent.create({
          data: { ...input, payload: input.payload as Prisma.InputJsonValue },
        })) as WebhookEventRecord;
        return { record, duplicate: false };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await db.webhookEvent.findUnique({
          where: {
            provider_providerAccount_eventId: {
              provider: input.provider,
              providerAccount: input.providerAccount,
              eventId: input.eventId,
            },
          },
        });
        if (!existing) throw error;
        return { record: existing as WebhookEventRecord, duplicate: true };
      }
    },
    findById: (id) => db.webhookEvent.findUnique({ where: { id } }) as Promise<WebhookEventRecord | null>,
    async markProcessing(id) {
      await db.webhookEvent.update({
        where: { id },
        data: { processingStatus: 'PROCESSING', attempts: { increment: 1 } },
      });
    },
    async markProcessed(id) {
      await db.webhookEvent.update({
        where: { id },
        data: { processingStatus: 'PROCESSED', processedAt: new Date() },
      });
    },
    async markFailed(id, error) {
      await db.webhookEvent.update({ where: { id }, data: { processingStatus: 'FAILED', lastError: error } });
    },
    listUnprocessed: (limit) =>
      db.webhookEvent.findMany({
        where: { processingStatus: { in: ['RECEIVED', 'FAILED'] } },
        take: limit,
      }) as Promise<WebhookEventRecord[]>,
  };

  const idempotency: Repositories['idempotency'] = {
    find: (tenantId, actorId, operation, key) =>
      db.idempotencyKey.findUnique({
        where: { tenantId_actorId_operation_key: { tenantId, actorId, operation, key } },
      }) as Promise<IdempotencyRecord | null>,
    async create(input) {
      try {
        return (await db.idempotencyKey.create({ data: { ...input, state: 'PENDING' } })) as IdempotencyRecord;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict('A request with this Idempotency-Key is already in flight');
        throw error;
      }
    },
    async complete(id, responseRef) {
      await db.idempotencyKey.update({ where: { id }, data: { state: 'COMPLETED', responseRef } });
    },
  };

  const outbox: Repositories['outbox'] = {
    append: (input) =>
      db.outboxEvent.create({
        data: { ...input, payload: input.payload as Prisma.InputJsonValue },
      }) as Promise<OutboxRecord>,
    async claimDue(now, limit) {
      const claimed = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        UPDATE outbox_events SET attempts = attempts + 1, next_attempt_at = ${now}::timestamptz + interval '60 seconds'
        WHERE id IN (
          SELECT id FROM outbox_events
          WHERE status = 'PENDING' AND next_attempt_at <= ${now}::timestamptz
          ORDER BY next_attempt_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id
      `);
      if (claimed.length === 0) return [];
      return db.outboxEvent.findMany({
        where: { id: { in: claimed.map((row) => row.id) } },
      }) as Promise<OutboxRecord[]>;
    },
    async markDispatched(id) {
      await db.outboxEvent.update({ where: { id }, data: { status: 'DISPATCHED', dispatchedAt: new Date() } });
    },
    async markFailed(id, error, nextAttemptAt) {
      const event = await db.outboxEvent.findUnique({ where: { id } });
      await db.outboxEvent.update({
        where: { id },
        data: {
          status: (event?.attempts ?? 0) >= 5 ? 'FAILED' : 'PENDING',
          lastError: error,
          nextAttemptAt,
        },
      });
    },
    findById: (id) => db.outboxEvent.findUnique({ where: { id } }) as Promise<OutboxRecord | null>,
  };

  const audit: Repositories['audit'] = {
    append: (input) => db.auditLog.create({ data: input as Prisma.AuditLogUncheckedCreateInput }) as Promise<AuditRecord>,
    async list(tenantId, filter) {
      const rows = (await db.auditLog.findMany({
        where: {
          tenantId,
          ...(filter.action ? { action: filter.action } : {}),
          ...(filter.entityType ? { entityType: filter.entityType } : {}),
          ...cursorWhere(filter.cursor),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      })) as AuditRecord[];
      return pageOf(rows, filter.limit);
    },
  };

  const notifications: Repositories['notifications'] = {
    async create(input) {
      try {
        const record = (await db.notification.create({ data: input })) as NotificationRecord;
        return { record, duplicate: false };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await db.notification.findUnique({
          where: {
            eventId_recipientId_channel: {
              eventId: input.eventId,
              recipientId: input.recipientId,
              channel: input.channel,
            },
          },
        });
        if (!existing) throw error;
        return { record: existing as NotificationRecord, duplicate: true };
      }
    },
    async markSent(id) {
      await db.notification.update({ where: { id }, data: { state: 'SENT', sentAt: new Date() } });
    },
    listPending: (limit) =>
      db.notification.findMany({ where: { state: 'PENDING' }, take: limit }) as Promise<NotificationRecord[]>,
  };

  return {
    users,
    sessions,
    tokens,
    tenants,
    memberships,
    invitations,
    categories,
    products,
    warehouses,
    inventory,
    movements,
    reservations,
    customers,
    orders,
    payments,
    refunds,
    reporting,
    mfa,
    recoveryCodes,
    shipments,
    webhooks,
    idempotency,
    outbox,
    audit,
    notifications,
    discounts,
  };
}
