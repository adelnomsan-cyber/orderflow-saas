import { Router, type RequestHandler } from 'express';
import {
  acceptInvitationBody,
  adjustStockBody,
  createCategoryBody,
  createCustomerBody,
  applyDiscountBody,
  createDiscountBody,
  createOrderBody,
  createPaymentBody,
  createProductBody,
  createRefundBody,
  createTenantBody,
  createWarehouseBody,
  inviteMemberBody,
  listDiscountsQuery,
  listInventoryQuery,
  listOrdersQuery,
  listProductsQuery,
  transferStockBody,
  transitionBody,
  updateCustomerBody,
  updateDiscountBody,
  updateMemberBody,
  updateProductBody,
  orderStateEnum,
} from '@orderflow/contracts';
import { normalizeLimit, notFound, validationFailed, type OrderState } from '@orderflow/domain';
import { z } from 'zod';
import { parse } from '../core/validation';
import {
  serializeCustomer,
  serializeInventory,
  serializeMovement,
  serializeDiscount,
  serializeOrder,
  serializePayment,
  serializeProduct,
  serializeRefund,
  serializeWarehouse,
} from '../core/serializers';
import { requestIdOf, tenantContext } from './context';
import type { Container } from '../container';
import { authenticate, requireAuth } from '../middleware/auth';
import { requireCapability, resolveTenant } from '../middleware/tenant';

const listCustomersQuery = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});

const reportQuery = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const auditQuery = z.object({
  action: z.string().max(64).optional(),
  entityType: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});

const movementsQuery = z.object({
  productId: z.string().uuid(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/**
 * Tenant-scoped API (spec 08). Every route under /:tenantId passes through
 * resolveTenant (membership verified) and an explicit capability check.
 */
export function tenantRouter(container: Container, generalLimiter: RequestHandler): Router {
  const router = Router();
  const { store } = container;

  /**
   * Tenant-scoped transaction: the row level security context is set to this tenant, so even a
   * query that forgets a tenant filter cannot read another organization's rows.
   */
  const tx = <T,>(req: import('express').Request, fn: (repos: import('@orderflow/db').Repositories) => Promise<T>) =>
    store.transaction(fn, { tenantId: req.tenant!.id });

  router.use(generalLimiter, authenticate(container.tokens, store), requireAuth);

  router.get('/', async (req, res) => {
    // Listing the caller's own organizations crosses tenants by nature: the membership rows are
    // read with the system flag and the user id is the filter.
    const tenants = await store.transaction(
      (repos) => container.tenantService.listForUser(repos, req.actor!.userId),
      { system: true },
    );
    res.json({
      items: tenants.map((tenant) => ({
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        currency: tenant.currency,
        role: null,
      })),
    });
  });

  router.post('/', async (req, res) => {
    const body = parse(createTenantBody, req.body);
    // Creating a workspace is the bootstrap case: the tenant does not exist yet, so there is no
    // tenant context to set. The service only writes the new tenant, its owner membership, its
    // default warehouse and the audit row that points at the new tenant.
    const tenant = await store.transaction(
      (repos) => container.tenantService.create(repos, req.actor!.userId, requestIdOf(req), body),
      { system: true },
    );
    res.status(201).json({ id: tenant.id, name: tenant.name, slug: tenant.slug, currency: tenant.currency });
  });

  /**
   * Invitation acceptance is the one tenant route a non-member may call, so the tenant travels in
   * the path and supplies the RLS context; the single-use token is the credential.
   */
  router.post('/:tenantId/invitations/accept', async (req, res) => {
    const body = parse(acceptInvitationBody, req.body);
    const rawTenantId = req.params.tenantId;
    const tenantId = Array.isArray(rawTenantId) ? rawTenantId[0] : rawTenantId;
    const membership = await store.transaction(
      (repos) =>
        container.tenantService.acceptInvitation(
          repos,
          req.actor!.userId,
          req.actor!.email,
          body.token,
          requestIdOf(req),
        ),
      { tenantId },
    );
    res.status(201).json({ tenantId: membership.tenantId, role: membership.role });
  });

  // ---- everything below is scoped to one tenant --------------------------------
  const scoped = Router({ mergeParams: true });
  scoped.use(resolveTenant(store, { mfaRequiredForPrivileged: container.config.MFA_REQUIRED_FOR_PRIVILEGED }));
  router.use('/:tenantId', scoped);

  scoped.get('/members', async (req, res) => {
    res.json({ items: await container.tenantService.listMembers(store.repos, tenantContext(req).tenantId) });
  });

  scoped.post('/invitations', requireCapability('members.write'), async (req, res) => {
    const body = parse(inviteMemberBody, req.body);
    const result = await tx(req, (repos) =>
      container.tenantService.invite(repos, tenantContext(req), body),
    );
    res.status(201).json({
      invitationId: result.invitationId,
      ...(container.config.exposeDevTokens && result.token ? { devInvitationToken: result.token } : {}),
    });
  });

  scoped.get('/invitations', async (req, res) => {
    const invitations = await container.tenantService.listInvitations(store.repos, tenantContext(req));
    res.json({
      items: invitations.map((invitation) => ({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt.toISOString(),
        usedAt: invitation.usedAt ? invitation.usedAt.toISOString() : null,
      })),
    });
  });

  scoped.patch('/members/:id', requireCapability('members.write'), async (req, res) => {
    const body = parse(updateMemberBody, req.body);
    const membership = await tx(req, (repos) =>
      container.tenantService.updateMember(repos, tenantContext(req), req.params.id as string, body),
    );
    res.json({ id: membership.id, role: membership.role, status: membership.status });
  });

  // ---- catalog ----------------------------------------------------------------
  scoped.get('/categories', async (req, res) => {
    const categories = await container.catalogService.listCategories(store.repos, tenantContext(req));
    res.json({ items: categories.map((category) => ({ id: category.id, name: category.name })) });
  });

  scoped.post('/categories', requireCapability('products.write'), async (req, res) => {
    const body = parse(createCategoryBody, req.body);
    const category = await tx(req, (repos) =>
      container.catalogService.createCategory(repos, tenantContext(req), body.name),
    );
    res.status(201).json({ id: category.id, name: category.name });
  });

  scoped.get('/products', async (req, res) => {
    const query = parse(listProductsQuery, req.query, 'query');
    const page = await container.catalogService.listProducts(store.repos, tenantContext(req), {
      ...(query.q ? { q: query.q } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.includeArchived ? { includeArchived: query.includeArchived } : {}),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({ items: page.items.map(serializeProduct), nextCursor: page.nextCursor });
  });

  scoped.post('/products', requireCapability('products.write'), async (req, res) => {
    const body = parse(createProductBody, req.body);
    const product = await tx(req, (repos) =>
      container.catalogService.createProduct(repos, tenantContext(req), body),
    );
    res.status(201).json(serializeProduct(product));
  });

  scoped.get('/products/:id', async (req, res) => {
    const product = await container.catalogService.getProduct(store.repos, tenantContext(req), req.params.id as string);
    res.json(serializeProduct(product));
  });

  scoped.patch('/products/:id', requireCapability('products.write'), async (req, res) => {
    const body = parse(updateProductBody, req.body);
    const product = await tx(req, (repos) =>
      container.catalogService.updateProduct(repos, tenantContext(req), req.params.id as string, body),
    );
    res.json(serializeProduct(product));
  });

  scoped.delete('/products/:id', requireCapability('products.write'), async (req, res) => {
    const product = await tx(req, (repos) =>
      container.catalogService.archiveProduct(repos, tenantContext(req), req.params.id as string),
    );
    res.json(serializeProduct(product));
  });

  // ---- customers --------------------------------------------------------------
  scoped.get('/customers', async (req, res) => {
    const query = parse(listCustomersQuery, req.query, 'query');
    const page = await container.customerService.list(store.repos, tenantContext(req), {
      ...(query.q ? { q: query.q } : {}),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({ items: page.items.map(serializeCustomer), nextCursor: page.nextCursor });
  });

  scoped.post('/customers', requireCapability('customers.write'), async (req, res) => {
    const body = parse(createCustomerBody, req.body);
    const customer = await tx(req, (repos) =>
      container.customerService.create(repos, tenantContext(req), body),
    );
    res.status(201).json(serializeCustomer(customer));
  });

  scoped.get('/customers/:id', async (req, res) => {
    const customer = await container.customerService.get(store.repos, tenantContext(req), req.params.id as string);
    res.json(serializeCustomer(customer));
  });

  scoped.patch('/customers/:id', requireCapability('customers.write'), async (req, res) => {
    const body = parse(updateCustomerBody, req.body);
    const customer = await tx(req, (repos) =>
      container.customerService.update(repos, tenantContext(req), req.params.id as string, body),
    );
    res.json(serializeCustomer(customer));
  });

  // ---- inventory --------------------------------------------------------------
  scoped.post('/inventory/transfers', requireCapability('inventory.write'), async (req, res) => {
    const body = parse(transferStockBody, req.body);
    const result = await tx(req, (repos) =>
      container.inventoryService.transfer(repos, tenantContext(req), {
        fromWarehouseId: body.fromWarehouseId,
        toWarehouseId: body.toWarehouseId,
        items: body.items,
        ...(body.reason ? { reason: body.reason } : {}),
      }),
    );
    res.status(201).json(result);
  });

  scoped.get('/inventory', async (req, res) => {
    const query = parse(listInventoryQuery, req.query, 'query');
    const page = await container.inventoryService.list(store.repos, tenantContext(req), {
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.lowStock ? { lowStock: query.lowStock } : {}),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({ items: page.items.map(serializeInventory), nextCursor: page.nextCursor });
  });

  scoped.post('/inventory/adjustments', requireCapability('inventory.write'), async (req, res) => {
    const body = parse(adjustStockBody, req.body);
    const row = await tx(req, (repos) =>
      container.inventoryService.adjust(repos, tenantContext(req), body),
    );
    res.status(201).json(
      serializeInventory({ ...row, available: row.onHand - row.reserved }),
    );
  });

  scoped.get('/inventory/movements', async (req, res) => {
    const query = parse(movementsQuery, req.query, 'query');
    const movements = await container.inventoryService.listMovements(
      store.repos,
      tenantContext(req),
      query.productId,
      query.limit ?? 50,
    );
    res.json({ items: movements.map(serializeMovement) });
  });

  scoped.get('/warehouses', async (req, res) => {
    const warehouses = await container.inventoryService.listWarehouses(store.repos, tenantContext(req));
    res.json({ items: warehouses.map(serializeWarehouse) });
  });

  scoped.post('/warehouses', requireCapability('settings.write'), async (req, res) => {
    const body = parse(createWarehouseBody, req.body);
    const warehouse = await tx(req, (repos) =>
      container.inventoryService.createWarehouse(repos, tenantContext(req), body),
    );
    res.status(201).json(serializeWarehouse(warehouse));
  });

  // ---- orders -----------------------------------------------------------------
  scoped.get('/orders', async (req, res) => {
    const query = parse(listOrdersQuery, req.query, 'query');
    const ctx = tenantContext(req);
    const page = await container.orderService.list(store.repos, ctx, {
      ...(query.state ? { state: query.state } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({ items: page.items.map((order) => serializeOrder(order, ctx.role)), nextCursor: page.nextCursor });
  });

  scoped.post('/orders', requireCapability('orders.write'), async (req, res) => {
    const body = parse(createOrderBody, req.body);
    const ctx = tenantContext(req);
    const order = await tx(req, (repos) => container.orderService.create(repos, ctx, body));
    res.status(201).json(serializeOrder(order, ctx.role));
  });

  scoped.get('/orders/:id', async (req, res) => {
    const ctx = tenantContext(req);
    const order = await container.orderService.get(store.repos, ctx, req.params.id as string);
    res.json(serializeOrder(order, ctx.role));
  });

  const transition = (target: OrderState): RequestHandler => async (req, res) => {
    const body = parse(transitionBody, req.body ?? {});
    const ctx = tenantContext(req);
    const order = await tx(req, (repos) =>
      container.orderService.transition(repos, ctx, req.params.id as string, target, {
        ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      }),
    );
    res.json(serializeOrder(order, ctx.role));
  };

  scoped.post('/orders/:id/cancel', requireCapability('orders.write'), transition('CANCELLED'));
  scoped.post('/orders/:id/process', requireCapability('orders.fulfill'), transition('PROCESSING'));
  scoped.post('/orders/:id/ship', requireCapability('orders.fulfill'), transition('SHIPPED'));
  scoped.post('/orders/:id/deliver', requireCapability('orders.fulfill'), transition('DELIVERED'));

  // ---- payments ---------------------------------------------------------------
  scoped.post('/orders/:id/payments', requireCapability('orders.write'), async (req, res) => {
    const body = parse(createPaymentBody, req.body ?? {});
    const idempotencyKey = req.header('idempotency-key') ?? undefined;
    const ctx = tenantContext(req);
    const result = await tx(req, (repos) =>
      container.paymentService.createAttempt(repos, ctx, req.params.id as string, {
        ...(body.outcome ? { outcome: body.outcome } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }),
    );
    res.status(result.replayed ? 200 : 201).json(serializePayment(result.payment));
  });

  scoped.get('/orders/:id/payments', requireCapability('payments.read'), async (req, res) => {
    const payments = await container.paymentService.listPayments(
      store.repos,
      tenantContext(req),
      req.params.id as string,
    );
    res.json({ items: payments.map(serializePayment) });
  });

  scoped.post('/payments/:id/refunds', requireCapability('refunds.write'), async (req, res) => {
    const body = parse(createRefundBody, req.body);
    const idempotencyKey = req.header('idempotency-key') ?? undefined;
    const refund = await tx(req, (repos) =>
      container.paymentService.refund(repos, tenantContext(req), req.params.id as string, body.amountMinor, {
        ...(body.reason ? { reason: body.reason } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }),
    );
    res.status(201).json(serializeRefund(refund));
  });

  // ---- reporting & audit ------------------------------------------------------
  scoped.get('/reports/dashboard', async (req, res) => {
    res.json(await container.reportingService.dashboard(store.repos, tenantContext(req)));
  });

  scoped.get('/reports/stock', requireCapability('inventory.read'), async (req, res) => {
    const query = parse(reportQuery, req.query, 'query');
    res.json(await container.reportingService.stock(store.repos, tenantContext(req), normalizeLimit(query.limit)));
  });

  scoped.post('/orders/:orderId/discount', requireCapability('orders.write'), async (req, res) => {
    const body = parse(applyDiscountBody, req.body);
    const ctx = tenantContext(req);
    const order = await tx(req, (repos) =>
      container.orderService.applyDiscount(repos, ctx, req.params.orderId as string, body.code),
    );
    res.json(serializeOrder(order, ctx.role));
  });

  scoped.post('/discounts', requireCapability('discounts.write'), async (req, res) => {
    const body = parse(createDiscountBody, req.body);
    const ctx = tenantContext(req);
    const discount = await tx(req, (repos) => container.discountService.create(repos, ctx, body));
    res.status(201).json(serializeDiscount(discount));
  });

  scoped.get('/discounts', requireCapability('discounts.read'), async (req, res) => {
    const query = parse(listDiscountsQuery, req.query, 'query');
    const ctx = tenantContext(req);
    const page = await container.discountService.list(store.repos, ctx, {
      ...(query.active === undefined ? {} : { active: query.active === 'true' }),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({
      items: page.items.map((item) => ({ ...serializeDiscount(item.discount), usage: item.usage })),
      nextCursor: page.nextCursor,
    });
  });

  scoped.patch('/discounts/:discountId', requireCapability('discounts.write'), async (req, res) => {
    const body = parse(updateDiscountBody, req.body);
    const ctx = tenantContext(req);
    const discount = await tx(req, (repos) =>
      container.discountService.update(repos, ctx, req.params.discountId as string, body),
    );
    res.json(serializeDiscount(discount));
  });

  scoped.get('/reports/analytics', requireCapability('reports.financial.read'), async (req, res) => {
    const query = parse(reportQuery, req.query, 'query');
    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    if (from > to) throw validationFailed('from must be before to');
    res.json(await container.reportingService.analytics(store.repos, tenantContext(req), from, to));
  });

  scoped.get('/reports/sales', requireCapability('reports.financial.read'), async (req, res) => {
    const query = parse(reportQuery, req.query, 'query');
    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    if (from > to) throw validationFailed('from must be before to');
    res.json(await container.reportingService.sales(store.repos, tenantContext(req), from, to));
  });

  scoped.get('/audit-logs', requireCapability('audit.read'), async (req, res) => {
    const query = parse(auditQuery, req.query, 'query');
    const page = await container.reportingService.auditLogs(store.repos, tenantContext(req), {
      ...(query.action ? { action: query.action } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      limit: normalizeLimit(query.limit),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    res.json({ items: page.items, nextCursor: page.nextCursor });
  });

  scoped.get('/orders/:id/timeline', async (req, res) => {
    const ctx = tenantContext(req);
    const order = await container.orderService.get(store.repos, ctx, req.params.id as string);
    if (!order) throw notFound('Order not found');
    const payments = await container.paymentService.listPayments(store.repos, ctx, order.id);
    res.json({
      order: serializeOrder(order, ctx.role),
      payments: payments.map(serializePayment),
      allowedTransitions: orderStateEnum.options.filter((state) => state !== order.state),
    });
  });

  return router;
}
