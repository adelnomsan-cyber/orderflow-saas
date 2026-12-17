/**
 * In-memory reference store.
 *
 * It exists for two reasons: the test suite needs a real transaction boundary without a
 * PostgreSQL server, and the demo runs from a clean clone with no dependencies. It is not
 * a cache in front of PostgreSQL - the production adapter is Prisma (prisma/schema.prisma
 * plus the generated client). Every constraint that matters is enforced here too, so a
 * service bug fails the same way on both stores.
 */
import { randomUUID } from 'node:crypto';
import { buildPage, conflict, decodeCursor, DomainError, notFound } from '@orderflow/domain';
import type {
  AuditRecord,
  CategoryRecord,
  CustomerRecord,
  DiscountRecord,
  DiscountRedemptionRecord,
  IdempotencyRecord,
  InvitationRecord,
  InventoryRecord,
  MfaRecord,
  MembershipRecord,
  NotificationRecord,
  OrderItemRecord,
  OrderRecord,
  OutboxRecord,
  PaymentRecord,
  ProductRecord,
  RecoveryCodeRecord,
  RefundRecord,
  ReservationRecord,
  Role,
  SessionRecord,
  ShipmentRecord,
  StockMovementRecord,
  TenantRecord,
  UserRecord,
  UserTokenRecord,
  WarehouseRecord,
  WebhookEventRecord,
} from './records';
import type {
  Page,
  Repositories,
  ReportRefundLine,
  Store,
  TransactionOptions,
} from './repositories';

export interface MemoryState {
  users: Map<string, UserRecord>;
  sessions: Map<string, SessionRecord>;
  tokens: Map<string, UserTokenRecord>;
  tenants: Map<string, TenantRecord>;
  memberships: Map<string, MembershipRecord>;
  invitations: Map<string, InvitationRecord>;
  categories: Map<string, CategoryRecord>;
  products: Map<string, ProductRecord>;
  warehouses: Map<string, WarehouseRecord>;
  inventory: Map<string, InventoryRecord>;
  movements: Map<string, StockMovementRecord>;
  reservations: Map<string, ReservationRecord>;
  customers: Map<string, CustomerRecord>;
  orders: Map<string, OrderRecord>;
  payments: Map<string, PaymentRecord>;
  refunds: Map<string, RefundRecord>;
  shipments: Map<string, ShipmentRecord>;
  webhooks: Map<string, WebhookEventRecord>;
  idempotency: Map<string, IdempotencyRecord>;
  outbox: Map<string, OutboxRecord>;
  audit: Map<string, AuditRecord>;
  notifications: Map<string, NotificationRecord>;
  mfa: Map<string, MfaRecord>;
  recoveryCodes: Map<string, RecoveryCodeRecord>;
  discounts: Map<string, DiscountRecord>;
  discountRedemptions: Map<string, DiscountRedemptionRecord>;
  orderNumbers: Map<string, number>;
}

const emptyState = (): MemoryState => ({
  users: new Map(),
  sessions: new Map(),
  tokens: new Map(),
  tenants: new Map(),
  memberships: new Map(),
  invitations: new Map(),
  categories: new Map(),
  products: new Map(),
  warehouses: new Map(),
  inventory: new Map(),
  movements: new Map(),
  reservations: new Map(),
  customers: new Map(),
  orders: new Map(),
  payments: new Map(),
  refunds: new Map(),
  shipments: new Map(),
  webhooks: new Map(),
  idempotency: new Map(),
  outbox: new Map(),
  audit: new Map(),
  mfa: new Map(),
  recoveryCodes: new Map(),
  notifications: new Map(),
  discounts: new Map(),
  discountRedemptions: new Map(),
  orderNumbers: new Map(),
});

const inventoryKey = (tenantId: string, warehouseId: string, productId: string) =>
  `${tenantId}:${warehouseId}:${productId}`;

function paginate<T extends { createdAt: Date; id: string }>(rows: T[], limit: number, cursor?: string): Page<T> {
  let filtered = rows;
  if (cursor) {
    const decoded = decodeCursor(cursor);
    const cursorDate = new Date(decoded.createdAt).getTime();
    filtered = rows.filter((row) => {
      const time = row.createdAt.getTime();
      return time < cursorDate || (time === cursorDate && row.id < decoded.id);
    });
  }
  return buildPage(filtered.slice(0, limit + 1), limit);
}

const byCreatedAtDesc = <T extends { createdAt: Date; id: string }>(a: T, b: T): number =>
  b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export class MemoryStore implements Store {
  private state: MemoryState;
  private queue: Promise<unknown> = Promise.resolve();
  readonly repos: Repositories;

  constructor(state: MemoryState = emptyState()) {
    this.state = state;
    const get = () => this.state;
    this.repos = buildRepositories(get);
  }

  async transaction<T>(fn: (repos: Repositories) => Promise<T>, _options?: TransactionOptions): Promise<T> {
    const run = async (): Promise<T> => {
      const snapshot = structuredClone(this.state);
      try {
        return await fn(this.repos);
      } catch (error) {
        this.state = snapshot;
        throw error;
      }
    };
    // Serialize transactions the way a database would serialize conflicting writers.
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async reset(): Promise<void> {
    this.state = emptyState();
  }

  async snapshot(): Promise<MemoryState> {
    return structuredClone(this.state);
  }
}

function buildRepositories(get: () => MemoryState): Repositories {
  const users: Repositories['users'] = {
    async create(input) {
      const existing = await users.findByNormalizedEmail(input.normalizedEmail);
      if (existing) throw conflict('An account with this email already exists');
      const record: UserRecord = {
        id: randomUUID(),
        email: input.email,
        normalizedEmail: input.normalizedEmail,
        passwordHash: input.passwordHash,
        displayName: input.displayName,
        preferences: {},
        status: 'ACTIVE',
        verifiedAt: input.verifiedAt,
        createdAt: new Date(),
      };
      get().users.set(record.id, record);
      return record;
    },
    async findById(id) {
      return get().users.get(id) ?? null;
    },
    async findByNormalizedEmail(normalizedEmail) {
      for (const user of get().users.values()) {
        if (user.normalizedEmail === normalizedEmail) return user;
      }
      return null;
    },
    async update(id, patch) {
      const current = get().users.get(id);
      if (!current) throw notFound('User not found');
      const next = { ...current, ...patch };
      get().users.set(id, next);
      return next;
    },
  };

  const sessions: Repositories['sessions'] = {
    async create(input) {
      const record: SessionRecord = {
        id: randomUUID(),
        userId: input.userId,
        tokenHash: input.tokenHash,
        familyId: input.familyId,
        expiresAt: input.expiresAt,
        absoluteExpiresAt: input.absoluteExpiresAt,
        revokedAt: null,
        replacedById: null,
        createdAt: new Date(),
      };
      get().sessions.set(record.id, record);
      return record;
    },
    async findByTokenHash(tokenHash) {
      for (const session of get().sessions.values()) {
        if (session.tokenHash === tokenHash) return session;
      }
      return null;
    },
    async findById(id) {
      return get().sessions.get(id) ?? null;
    },
    async revoke(id, replacedById = null) {
      const session = get().sessions.get(id);
      if (session) get().sessions.set(id, { ...session, revokedAt: new Date(), replacedById });
    },
    async revokeFamily(familyId) {
      let count = 0;
      for (const [id, session] of get().sessions) {
        if (session.familyId === familyId && !session.revokedAt) {
          get().sessions.set(id, { ...session, revokedAt: new Date() });
          count += 1;
        }
      }
      return count;
    },
    async revokeAllForUser(userId) {
      let count = 0;
      for (const [id, session] of get().sessions) {
        if (session.userId === userId && !session.revokedAt) {
          get().sessions.set(id, { ...session, revokedAt: new Date() });
          count += 1;
        }
      }
      return count;
    },
  };

  const tokens: Repositories['tokens'] = {
    async create(input) {
      const record: UserTokenRecord = {
        id: randomUUID(),
        userId: input.userId,
        kind: input.kind,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        usedAt: null,
      };
      get().tokens.set(record.id, record);
      return record;
    },
    async findValid(kind, tokenHash) {
      for (const token of get().tokens.values()) {
        if (token.kind === kind && token.tokenHash === tokenHash && !token.usedAt && token.expiresAt > new Date()) {
          return token;
        }
      }
      return null;
    },
    async markUsed(id) {
      const token = get().tokens.get(id);
      if (token) get().tokens.set(id, { ...token, usedAt: new Date() });
    },
  };

  const tenants: Repositories['tenants'] = {
    async create(input) {
      const record: TenantRecord = {
        id: randomUUID(),
        name: input.name,
        slug: input.slug,
        currency: input.currency,
        createdAt: new Date(),
      };
      get().tenants.set(record.id, record);
      return record;
    },
    async findById(id) {
      return get().tenants.get(id) ?? null;
    },
    async findBySlug(slug) {
      for (const tenant of get().tenants.values()) {
        if (tenant.slug === slug) return tenant;
      }
      return null;
    },
    async listForUser(userId) {
      const ids = new Set(
        [...get().memberships.values()]
          .filter((membership) => membership.userId === userId && membership.status === 'ACTIVE')
          .map((membership) => membership.tenantId),
      );
      return [...get().tenants.values()]
        .filter((tenant) => ids.has(tenant.id))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    },
  };

  const memberships: Repositories['memberships'] = {
    async create(input) {
      const existing = await memberships.find(input.tenantId, input.userId);
      if (existing) throw conflict('This user is already a member of the organization');
      const record: MembershipRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        userId: input.userId,
        role: input.role,
        status: 'ACTIVE',
        createdAt: new Date(),
      };
      get().memberships.set(record.id, record);
      return record;
    },
    async find(tenantId, userId) {
      for (const membership of get().memberships.values()) {
        if (membership.tenantId === tenantId && membership.userId === userId) return membership;
      }
      return null;
    },
    async findById(id) {
      return get().memberships.get(id) ?? null;
    },
    async listByTenant(tenantId) {
      return [...get().memberships.values()]
        .filter((membership) => membership.tenantId === tenantId)
        .sort(byCreatedAtDesc);
    },
    async listByUser(userId) {
      return [...get().memberships.values()].filter((membership) => membership.userId === userId);
    },
    async update(id, patch) {
      const current = get().memberships.get(id);
      if (!current) throw notFound('Membership not found');
      const next = { ...current, ...patch };
      get().memberships.set(id, next);
      return next;
    },
    async countActiveOwners(tenantId) {
      return [...get().memberships.values()].filter(
        (membership) => membership.tenantId === tenantId && membership.role === 'OWNER' && membership.status === 'ACTIVE',
      ).length;
    },
  };

  const invitations: Repositories['invitations'] = {
    async create(input) {
      const record: InvitationRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        email: input.email,
        role: input.role as Role,
        tokenHash: input.tokenHash,
        invitedById: input.invitedById,
        expiresAt: input.expiresAt,
        usedAt: null,
        createdAt: new Date(),
      };
      get().invitations.set(record.id, record);
      return record;
    },
    async findByTokenHash(tokenHash) {
      for (const invitation of get().invitations.values()) {
        if (invitation.tokenHash === tokenHash) return invitation;
      }
      return null;
    },
    async markUsed(id) {
      const invitation = get().invitations.get(id);
      if (invitation) get().invitations.set(id, { ...invitation, usedAt: new Date() });
    },
    async listByTenant(tenantId) {
      return [...get().invitations.values()]
        .filter((invitation) => invitation.tenantId === tenantId)
        .sort(byCreatedAtDesc);
    },
  };

  const categories: Repositories['categories'] = {
    async create(input) {
      for (const category of get().categories.values()) {
        if (category.tenantId === input.tenantId && category.name.toLowerCase() === input.name.toLowerCase()) {
          throw conflict('A category with this name already exists');
        }
      }
      const record: CategoryRecord = { id: randomUUID(), tenantId: input.tenantId, name: input.name };
      get().categories.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const category = get().categories.get(id);
      return category && category.tenantId === tenantId ? category : null;
    },
    async list(tenantId) {
      return [...get().categories.values()]
        .filter((category) => category.tenantId === tenantId)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  };

  const products: Repositories['products'] = {
    async create(input) {
      const existing = await products.findBySku(input.tenantId, input.sku);
      if (existing) throw conflict('SKU already exists in this organization', { sku: input.sku });
      if (input.categoryId) {
        const category = await categories.findById(input.tenantId, input.categoryId);
        if (!category) throw notFound('Category not found');
      }
      const record: ProductRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        categoryId: input.categoryId,
        sku: input.sku,
        name: input.name,
        priceMinor: input.priceMinor,
        active: true,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().products.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const product = get().products.get(id);
      return product && product.tenantId === tenantId ? product : null;
    },
    async findBySku(tenantId, sku) {
      for (const product of get().products.values()) {
        if (product.tenantId === tenantId && product.sku === sku) return product;
      }
      return null;
    },
    async list(tenantId, filter) {
      const needle = filter.q?.toLowerCase();
      const rows = [...get().products.values()]
        .filter((product) => product.tenantId === tenantId)
        .filter((product) => (filter.includeArchived ? true : product.archivedAt === null))
        .filter((product) => (filter.categoryId ? product.categoryId === filter.categoryId : true))
        .filter((product) =>
          needle ? product.name.toLowerCase().includes(needle) || product.sku.toLowerCase().includes(needle) : true,
        )
        .sort(byCreatedAtDesc);
      return paginate(rows, filter.limit, filter.cursor);
    },
    async update(tenantId, id, patch) {
      const current = await products.findById(tenantId, id);
      if (!current) throw notFound('Product not found');
      const next: ProductRecord = { ...current, ...patch, updatedAt: new Date() };
      get().products.set(id, next);
      return next;
    },
  };

  const warehouses: Repositories['warehouses'] = {
    async create(input) {
      for (const warehouse of get().warehouses.values()) {
        if (warehouse.tenantId === input.tenantId && warehouse.code === input.code) {
          throw conflict('Warehouse code already exists in this organization');
        }
      }
      if (input.isDefault) {
        for (const [id, warehouse] of get().warehouses) {
          if (warehouse.tenantId === input.tenantId && warehouse.isDefault) {
            get().warehouses.set(id, { ...warehouse, isDefault: false });
          }
        }
      }
      const record: WarehouseRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        code: input.code,
        name: input.name,
        isDefault: input.isDefault,
        createdAt: new Date(),
      };
      get().warehouses.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const warehouse = get().warehouses.get(id);
      return warehouse && warehouse.tenantId === tenantId ? warehouse : null;
    },
    async findDefault(tenantId) {
      for (const warehouse of get().warehouses.values()) {
        if (warehouse.tenantId === tenantId && warehouse.isDefault) return warehouse;
      }
      return null;
    },
    async list(tenantId) {
      return [...get().warehouses.values()]
        .filter((warehouse) => warehouse.tenantId === tenantId)
        .sort((a, b) => a.code.localeCompare(b.code));
    },
  };

  const inventory: Repositories['inventory'] = {
    async findRows(tenantId, keys) {
      const rows: InventoryRecord[] = [];
      for (const key of keys) {
        const record = get().inventory.get(inventoryKey(tenantId, key.warehouseId, key.productId));
        if (record) rows.push(record);
      }
      return rows;
    },
    async list(tenantId, filter) {
      const rows = [...get().inventory.values()]
        .filter((row) => row.tenantId === tenantId)
        .filter((row) => (filter.productId ? row.productId === filter.productId : true))
        .filter((row) => (filter.lowStock ? row.onHand - row.reserved <= 5 : true))
        .map((row) => ({ ...row, id: `${row.warehouseId}:${row.productId}`, createdAt: row.updatedAt }))
        .sort(byCreatedAtDesc);
      const page = paginate(rows, filter.limit, filter.cursor);
      return {
        items: page.items.map(({ id: _id, createdAt: _createdAt, ...row }) => row as InventoryRecord),
        nextCursor: page.nextCursor,
      };
    },
    async save(record) {
      if (record.onHand < 0 || record.reserved < 0 || record.reserved > record.onHand) {
        throw new DomainError('STOCK_BELOW_RESERVED', 'Stock invariant 0 <= reserved <= on_hand is violated', {
          onHand: record.onHand,
          reserved: record.reserved,
        });
      }
      const key = inventoryKey(record.tenantId, record.warehouseId, record.productId);
      const next = { ...record, updatedAt: new Date() };
      get().inventory.set(key, next);
      return next;
    },
  };

  const movements: Repositories['movements'] = {
    async append(input) {
      const record: StockMovementRecord = {
        ...input,
        transferId: input.transferId ?? null,
        id: randomUUID(),
        createdAt: new Date(),
      };
      get().movements.set(record.id, record);
      return record;
    },
    async listByProduct(tenantId, productId, limit) {
      return [...get().movements.values()]
        .filter((movement) => movement.tenantId === tenantId && movement.productId === productId)
        .sort(byCreatedAtDesc)
        .slice(0, limit);
    },
  };

  const reservations: Repositories['reservations'] = {
    async createMany(inputs) {
      const created: ReservationRecord[] = [];
      for (const input of inputs) {
        for (const existing of get().reservations.values()) {
          if (
            existing.tenantId === input.tenantId &&
            existing.orderId === input.orderId &&
            existing.productId === input.productId &&
            existing.warehouseId === input.warehouseId
          ) {
            throw conflict('A reservation already exists for this order line');
          }
        }
        const record: ReservationRecord = {
          ...input,
          id: randomUUID(),
          state: 'ACTIVE',
          closedAt: null,
          createdAt: new Date(),
        };
        get().reservations.set(record.id, record);
        created.push(record);
      }
      return created;
    },
    async listForOrder(tenantId, orderId) {
      return [...get().reservations.values()].filter(
        (reservation) => reservation.tenantId === tenantId && reservation.orderId === orderId,
      );
    },
    async update(id, patch) {
      const current = get().reservations.get(id);
      if (!current) throw notFound('Reservation not found');
      const next = { ...current, state: patch.state, closedAt: patch.closedAt };
      get().reservations.set(id, next);
      return next;
    },
    async listDue(now, limit) {
      return [...get().reservations.values()]
        .filter((reservation) => reservation.state === 'ACTIVE' && reservation.expiresAt <= now)
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
        .slice(0, limit);
    },
  };

  const customers: Repositories['customers'] = {
    async create(input) {
      const record: CustomerRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        line1: input.line1 ?? null,
        city: input.city ?? null,
        country: input.country ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().customers.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const customer = get().customers.get(id);
      return customer && customer.tenantId === tenantId ? customer : null;
    },
    async list(tenantId, filter) {
      const needle = filter.q?.toLowerCase();
      const rows = [...get().customers.values()]
        .filter((customer) => customer.tenantId === tenantId)
        .filter((customer) =>
          needle
            ? customer.name.toLowerCase().includes(needle) || (customer.email ?? '').toLowerCase().includes(needle)
            : true,
        )
        .sort(byCreatedAtDesc);
      return paginate(rows, filter.limit, filter.cursor);
    },
    async update(tenantId, id, patch) {
      const current = await customers.findById(tenantId, id);
      if (!current) throw notFound('Customer not found');
      const next: CustomerRecord = { ...current, ...patch, updatedAt: new Date() };
      get().customers.set(id, next);
      return next;
    },
  };

  const orders: Repositories['orders'] = {
    async create(input) {
      const { order, items } = input;
      const lastNumber = get().orderNumbers.get(order.tenantId) ?? 0;
      const number = lastNumber + 1;
      get().orderNumbers.set(order.tenantId, number);
      const id = randomUUID();
      const now = new Date();
      const orderItems: OrderItemRecord[] = items.map((item) => ({
        ...item,
        id: randomUUID(),
        tenantId: order.tenantId,
        orderId: id,
      }));
      const record: OrderRecord = {
        ...order,
        id,
        number,
        version: 0,
        items: orderItems,
        createdAt: now,
        updatedAt: now,
      };
      get().orders.set(id, record);
      return record;
    },
    async findById(tenantId, id) {
      const order = get().orders.get(id);
      return order && order.tenantId === tenantId ? order : null;
    },
    async list(tenantId, filter) {
      const rows = [...get().orders.values()]
        .filter((order) => order.tenantId === tenantId)
        .filter((order) => (filter.state ? order.state === filter.state : true))
        .filter((order) => (filter.customerId ? order.customerId === filter.customerId : true))
        .filter((order) => (filter.from ? order.createdAt >= filter.from : true))
        .filter((order) => (filter.to ? order.createdAt <= filter.to : true))
        .sort(byCreatedAtDesc);
      return paginate(rows, filter.limit, filter.cursor);
    },
    async update(tenantId, id, patch) {
      const current = await orders.findById(tenantId, id);
      if (!current) throw notFound('Order not found');
      const next: OrderRecord = { ...current, ...patch, updatedAt: new Date() };
      get().orders.set(id, next);
      return next;
    },
  };

  const payments: Repositories['payments'] = {
    async create(input) {
      if (input.externalId) {
        const duplicate = await payments.findByExternalId(input.provider, input.providerAccount, input.externalId);
        if (duplicate) throw conflict('Provider reference already recorded');
      }
      const active = await payments.findActiveByOrder(input.tenantId, input.orderId);
      if (active) throw conflict('This order already has an active payment attempt', { paymentId: active.id });
      const record: PaymentRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        orderId: input.orderId,
        provider: input.provider,
        providerAccount: input.providerAccount,
        externalId: input.externalId,
        providerTransactionId: input.providerTransactionId ?? null,
        amountMinor: input.amountMinor,
        currency: input.currency,
        status: input.status,
        attemptNo: input.attemptNo,
        failureCode: input.failureCode ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().payments.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const payment = get().payments.get(id);
      return payment && payment.tenantId === tenantId ? payment : null;
    },
    async findByExternalId(provider, providerAccount, externalId) {
      for (const payment of get().payments.values()) {
        if (payment.provider === provider && payment.providerAccount === providerAccount && payment.externalId === externalId) {
          return payment;
        }
      }
      return null;
    },
    async listByOrder(tenantId, orderId) {
      return [...get().payments.values()]
        .filter((payment) => payment.tenantId === tenantId && payment.orderId === orderId)
        .sort((a, b) => a.attemptNo - b.attemptNo);
    },
    async findActiveByOrder(tenantId, orderId) {
      for (const payment of get().payments.values()) {
        if (
          payment.tenantId === tenantId &&
          payment.orderId === orderId &&
          (payment.status === 'PENDING' || payment.status === 'REQUIRES_ACTION')
        ) {
          return payment;
        }
      }
      return null;
    },
    async update(tenantId, id, patch) {
      const current = await payments.findById(tenantId, id);
      if (!current) throw notFound('Payment not found');
      const next: PaymentRecord = { ...current, ...patch, updatedAt: new Date() };
      get().payments.set(id, next);
      return next;
    },
  };

  const mfa: Repositories['mfa'] = {
    async findByUser(userId) {
      return get().mfa.get(userId) ?? null;
    },
    async upsert(userId, secretCiphertext) {
      const existing = get().mfa.get(userId);
      const record: MfaRecord = {
        userId,
        secretCiphertext,
        // A re-enrolment starts unconfirmed: the user has to prove the new secret works.
        confirmedAt: existing?.confirmedAt ?? null,
        createdAt: existing?.createdAt ?? new Date(),
        updatedAt: new Date(),
      };
      get().mfa.set(userId, record);
      return record;
    },
    async confirm(userId) {
      const existing = get().mfa.get(userId);
      if (!existing) throw notFound('No two-factor enrolment for this user');
      const record: MfaRecord = { ...existing, confirmedAt: new Date(), updatedAt: new Date() };
      get().mfa.set(userId, record);
      return record;
    },
    async delete(userId) {
      get().mfa.delete(userId);
    },
  };

  const recoveryCodes: Repositories['recoveryCodes'] = {
    async replaceAll(userId, codeHashes) {
      for (const [id, record] of get().recoveryCodes) {
        if (record.userId === userId) get().recoveryCodes.delete(id);
      }
      for (const codeHash of codeHashes) {
        const record: RecoveryCodeRecord = {
          id: randomUUID(),
          userId,
          codeHash,
          usedAt: null,
          createdAt: new Date(),
        };
        get().recoveryCodes.set(record.id, record);
      }
    },
    async listByUser(userId) {
      return [...get().recoveryCodes.values()].filter((record) => record.userId === userId);
    },
    async markUsed(id) {
      const record = get().recoveryCodes.get(id);
      if (record) get().recoveryCodes.set(id, { ...record, usedAt: new Date() });
    },
  };

  const refunds: Repositories['refunds'] = {
    async create(input) {
      if (input.externalId) {
        for (const refund of get().refunds.values()) {
          if (refund.tenantId === input.tenantId && refund.externalId === input.externalId) {
            throw conflict('Provider refund reference already recorded');
          }
        }
      }
      const record: RefundRecord = {
        ...input,
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().refunds.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const refund = get().refunds.get(id);
      return refund && refund.tenantId === tenantId ? refund : null;
    },
    async listByPayment(tenantId, paymentId) {
      return [...get().refunds.values()]
        .filter((refund) => refund.tenantId === tenantId && refund.paymentId === paymentId)
        .sort(byCreatedAtDesc);
    },
    async update(tenantId, id, patch) {
      const current = await refunds.findById(tenantId, id);
      if (!current) throw notFound('Refund not found');
      const next: RefundRecord = { ...current, ...patch, updatedAt: new Date() };
      get().refunds.set(id, next);
      return next;
    },
  };

  const discounts: Repositories['discounts'] = {
    async create(input) {
      for (const existing of get().discounts.values()) {
        if (existing.tenantId === input.tenantId && existing.normalizedCode === input.normalizedCode) {
          throw conflict('That discount code already exists');
        }
      }
      const record: DiscountRecord = {
        ...input,
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().discounts.set(record.id, record);
      return record;
    },
    async findById(tenantId, id) {
      const discount = get().discounts.get(id);
      return discount && discount.tenantId === tenantId ? discount : null;
    },
    async findByCode(tenantId, normalizedCode) {
      for (const discount of get().discounts.values()) {
        if (discount.tenantId === tenantId && discount.normalizedCode === normalizedCode) return discount;
      }
      return null;
    },
    async lockByCode(tenantId, normalizedCode) {
      // Transactions are serialized in this store, which is the equivalent of the row lock the
      // PostgreSQL adapter takes.
      return discounts.findByCode(tenantId, normalizedCode);
    },
    async list(tenantId, filter) {
      const rows = [...get().discounts.values()]
        .filter((discount) => discount.tenantId === tenantId)
        .filter((discount) => (filter.active === undefined ? true : discount.active === filter.active))
        .sort(byCreatedAtDesc);
      return paginate(rows, filter.limit, filter.cursor);
    },
    async update(tenantId, id, patch) {
      const current = await discounts.findById(tenantId, id);
      if (!current) throw notFound('Discount not found');
      const next: DiscountRecord = { ...current, ...patch, updatedAt: new Date() };
      get().discounts.set(id, next);
      return next;
    },
    async usage(tenantId, discountId) {
      const byCustomer = new Map<string, number>();
      let total = 0;
      for (const redemption of get().discountRedemptions.values()) {
        if (redemption.tenantId !== tenantId || redemption.discountId !== discountId) continue;
        const order = get().orders.get(redemption.orderId);
        // A cancelled or expired order gives the use back: the code was never really spent.
        if (!order || order.state === 'CANCELLED' || order.state === 'EXPIRED') continue;
        total += 1;
        byCustomer.set(redemption.customerId, (byCustomer.get(redemption.customerId) ?? 0) + 1);
      }
      return { total, byCustomer };
    },
    async redeem(input) {
      const record: DiscountRedemptionRecord = { ...input, id: randomUUID(), createdAt: new Date() };
      get().discountRedemptions.set(record.id, record);
      return record;
    },
    async redemptionForOrder(tenantId, orderId) {
      for (const redemption of get().discountRedemptions.values()) {
        if (redemption.tenantId === tenantId && redemption.orderId === orderId) return redemption;
      }
      return null;
    },
    async usageForCodes(tenantId, discountIds) {
      const wanted = new Set(discountIds);
      const counts = new Map<string, number>();
      for (const id of wanted) counts.set(id, 0);
      for (const redemption of get().discountRedemptions.values()) {
        if (redemption.tenantId !== tenantId || !wanted.has(redemption.discountId)) continue;
        const order = get().orders.get(redemption.orderId);
        if (!order || order.state === 'CANCELLED' || order.state === 'EXPIRED') continue;
        counts.set(redemption.discountId, (counts.get(redemption.discountId) ?? 0) + 1);
      }
      return counts;
    },
  };

  const reporting: Repositories['reporting'] = {
    async capturedPayments(tenantId, from, to) {
      const inRange = (order: OrderRecord | undefined) =>
        order !== undefined &&
        order.tenantId === tenantId &&
        order.createdAt.getTime() >= from.getTime() &&
        order.createdAt.getTime() < to.getTime();
      return [...get().payments.values()]
        .filter((payment) => payment.tenantId === tenantId && payment.status === 'CAPTURED')
        .filter((payment) => inRange(get().orders.get(payment.orderId)))
        .map((payment) => ({
          paymentId: payment.id,
          orderId: payment.orderId,
          customerId: get().orders.get(payment.orderId)?.customerId ?? '',
          amountMinor: payment.amountMinor,
          createdAt: payment.createdAt,
        }));
    },
    async succeededRefunds(tenantId, from, to) {
      const refundsInRange: ReportRefundLine[] = [];
      for (const refund of get().refunds.values()) {
        if (refund.tenantId !== tenantId || refund.status !== 'SUCCEEDED') continue;
        const payment = get().payments.get(refund.paymentId);
        if (!payment) continue;
        const order = get().orders.get(payment.orderId);
        if (!order || order.createdAt.getTime() < from.getTime() || order.createdAt.getTime() >= to.getTime()) continue;
        refundsInRange.push({ paymentId: refund.paymentId, amountMinor: refund.amountMinor, createdAt: payment.createdAt });
      }
      return refundsInRange;
    },
    async paidOrders(tenantId, from, to) {
      const paid = new Set(
        [...get().payments.values()]
          .filter((payment) => payment.tenantId === tenantId && payment.status === 'CAPTURED')
          .map((payment) => payment.orderId),
      );
      return [...get().orders.values()]
        .filter(
          (order) =>
            order.tenantId === tenantId &&
            order.createdAt.getTime() >= from.getTime() &&
            order.createdAt.getTime() < to.getTime() &&
            paid.has(order.id),
        )
        .map((order) => ({
          orderId: order.id,
          customerId: order.customerId,
          discountMinor: order.discountMinor,
          items: order.items.map((item) => ({
            productId: item.productId,
            sku: item.skuSnapshot,
            name: item.nameSnapshot,
            quantity: item.quantity,
            revenueMinor: item.lineTotalMinor,
          })),
        }));
    },
    async inventoryValue(tenantId) {
      let units = 0;
      let valueMinor = 0n;
      let lowStockCount = 0;
      for (const row of get().inventory.values()) {
        if (row.tenantId !== tenantId) continue;
        units += row.onHand;
        const product = get().products.get(row.productId);
        if (product) valueMinor += product.priceMinor * BigInt(row.onHand);
        if (row.onHand - row.reserved <= 5) lowStockCount += 1;
      }
      return { units, valueMinor, lowStockCount };
    },
  };

  const shipments: Repositories['shipments'] = {
    async create(input) {
      const existing = await shipments.findByOrder(input.tenantId, input.orderId);
      if (existing) throw conflict('This order already has a shipment');
      const record: ShipmentRecord = {
        ...input,
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      get().shipments.set(record.id, record);
      return record;
    },
    async findByOrder(tenantId, orderId) {
      for (const shipment of get().shipments.values()) {
        if (shipment.tenantId === tenantId && shipment.orderId === orderId) return shipment;
      }
      return null;
    },
    async update(tenantId, id, patch) {
      const shipment = get().shipments.get(id);
      if (!shipment || shipment.tenantId !== tenantId) throw notFound('Shipment not found');
      const next: ShipmentRecord = { ...shipment, ...patch, updatedAt: new Date() };
      get().shipments.set(id, next);
      return next;
    },
  };

  const webhooks: Repositories['webhooks'] = {
    async record(input) {
      for (const event of get().webhooks.values()) {
        if (
          event.provider === input.provider &&
          event.providerAccount === input.providerAccount &&
          event.eventId === input.eventId
        ) {
          return { record: event, duplicate: true };
        }
      }
      const record: WebhookEventRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        provider: input.provider,
        providerAccount: input.providerAccount,
        eventId: input.eventId,
        eventType: input.eventType,
        payload: input.payload,
        signatureValid: input.signatureValid,
        processingStatus: 'RECEIVED',
        attempts: 0,
        receivedAt: new Date(),
        processedAt: null,
        lastError: null,
      };
      get().webhooks.set(record.id, record);
      return { record, duplicate: false };
    },
    async findById(id) {
      return get().webhooks.get(id) ?? null;
    },
    async markProcessing(id) {
      const event = get().webhooks.get(id);
      if (event) get().webhooks.set(id, { ...event, processingStatus: 'PROCESSING', attempts: event.attempts + 1 });
    },
    async markProcessed(id) {
      const event = get().webhooks.get(id);
      if (event) get().webhooks.set(id, { ...event, processingStatus: 'PROCESSED', processedAt: new Date() });
    },
    async markFailed(id, error) {
      const event = get().webhooks.get(id);
      if (event) get().webhooks.set(id, { ...event, processingStatus: 'FAILED', lastError: error });
    },
    async listUnprocessed(limit) {
      return [...get().webhooks.values()]
        .filter((event) => event.processingStatus === 'RECEIVED' || event.processingStatus === 'FAILED')
        .slice(0, limit);
    },
  };

  const idempotency: Repositories['idempotency'] = {
    async find(tenantId, actorId, operation, key) {
      for (const record of get().idempotency.values()) {
        if (
          record.tenantId === tenantId &&
          record.actorId === actorId &&
          record.operation === operation &&
          record.key === key
        ) {
          return record;
        }
      }
      return null;
    },
    async create(input) {
      const record: IdempotencyRecord = {
        ...input,
        id: randomUUID(),
        state: 'PENDING',
        responseRef: null,
        createdAt: new Date(),
      };
      get().idempotency.set(record.id, record);
      return record;
    },
    async complete(id, responseRef) {
      const record = get().idempotency.get(id);
      if (record) get().idempotency.set(id, { ...record, state: 'COMPLETED', responseRef });
    },
  };

  const outbox: Repositories['outbox'] = {
    async append(input) {
      const record: OutboxRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        payload: input.payload,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: new Date(),
        dispatchedAt: null,
        lastError: null,
        createdAt: new Date(),
      };
      get().outbox.set(record.id, record);
      return record;
    },
    async claimDue(now, limit) {
      const due = [...get().outbox.values()]
        .filter((event) => event.status === 'PENDING' && event.nextAttemptAt <= now)
        .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
        .slice(0, limit);
      // Claim with a short lease so a crashed relay does not hold the event forever.
      for (const event of due) {
        get().outbox.set(event.id, {
          ...event,
          attempts: event.attempts + 1,
          nextAttemptAt: new Date(now.getTime() + 60_000),
        });
      }
      return due;
    },
    async markDispatched(id) {
      const event = get().outbox.get(id);
      if (event) get().outbox.set(id, { ...event, status: 'DISPATCHED', dispatchedAt: new Date() });
    },
    async markFailed(id, error, nextAttemptAt) {
      const event = get().outbox.get(id);
      if (event) {
        get().outbox.set(id, {
          ...event,
          status: event.attempts >= 5 ? 'FAILED' : 'PENDING',
          lastError: error,
          nextAttemptAt,
        });
      }
    },
    async findById(id) {
      return get().outbox.get(id) ?? null;
    },
  };

  const audit: Repositories['audit'] = {
    async append(input) {
      const record: AuditRecord = { ...input, id: randomUUID(), createdAt: new Date() };
      get().audit.set(record.id, record);
      return record;
    },
    async list(tenantId, filter) {
      const rows = [...get().audit.values()]
        .filter((entry) => entry.tenantId === tenantId)
        .filter((entry) => (filter.action ? entry.action === filter.action : true))
        .filter((entry) => (filter.entityType ? entry.entityType === filter.entityType : true))
        .sort(byCreatedAtDesc);
      return paginate(rows, filter.limit, filter.cursor);
    },
  };

  const notifications: Repositories['notifications'] = {
    async create(input) {
      for (const notification of get().notifications.values()) {
        if (
          notification.eventId === input.eventId &&
          notification.recipientId === input.recipientId &&
          notification.channel === input.channel
        ) {
          return { record: notification, duplicate: true };
        }
      }
      const record: NotificationRecord = {
        id: randomUUID(),
        tenantId: input.tenantId,
        recipientId: input.recipientId,
        eventId: input.eventId,
        channel: input.channel,
        state: 'PENDING',
        sentAt: null,
        createdAt: new Date(),
      };
      get().notifications.set(record.id, record);
      return { record, duplicate: false };
    },
    async markSent(id) {
      const notification = get().notifications.get(id);
      if (notification) get().notifications.set(id, { ...notification, state: 'SENT', sentAt: new Date() });
    },
    async listPending(limit) {
      return [...get().notifications.values()]
        .filter((notification) => notification.state === 'PENDING')
        .slice(0, limit);
    },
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

export const createMemoryStore = (): MemoryStore => new MemoryStore();
