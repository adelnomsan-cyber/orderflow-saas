import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createAccount,
  createCustomer,
  createHarness,
  createOrder,
  createProduct,
  receiveStock,
} from '../support/test-app';

async function inventoryOf(harness: ReturnType<typeof createHarness>, account: Awaited<ReturnType<typeof createAccount>>, productId: string) {
  const res = await request(harness.app)
    .get(`/api/v1/tenants/${account.tenantId}/inventory?productId=${productId}`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .expect(200);
  return res.body.items[0] as { onHand: number; reserved: number; available: number } | undefined;
}

async function pay(harness: ReturnType<typeof createHarness>, account: Awaited<ReturnType<typeof createAccount>>, orderId: string) {
  const res = await request(harness.app)
    .post(`/api/v1/tenants/${account.tenantId}/orders/${orderId}/payments`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send({ outcome: 'SUCCESS' });
  expect(res.status).toBe(201);
  return res.body;
}

describe('order and inventory correctness (AC-05, AC-06, AC-07, AC-11)', () => {
  it('reserves stock, writes a ledger row and snapshots the price', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'orders@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'P-1', name: 'Kettle', priceMinor: '2599' });
    await receiveStock(harness, owner, productId, 10);

    const res = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 3 }] });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('PENDING_PAYMENT');
    expect(res.body.totalMinor).toBe('7797');
    expect(res.body.items[0].unitPriceMinor).toBe('2599');

    const stock = await inventoryOf(harness, owner, productId);
    expect(stock).toEqual({ onHand: 10, reserved: 3, available: 7, warehouseId: owner.warehouseId, productId, updatedAt: expect.any(String) });

    const movements = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory/movements?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const types = movements.body.items.map((item: { type: string }) => item.type);
    expect(types).toContain('RECEIPT');
    expect(types).toContain('RESERVATION');
  });

  it('aggregates duplicate lines for the same product (AC-06)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'orders2@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'P-2', name: 'Mug', priceMinor: '1000' });
    await receiveStock(harness, owner, productId, 5);

    const res = await createOrder(harness, owner, {
      customerId: customer,
      items: [
        { productId, quantity: 2 },
        { productId, quantity: 1 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(3);
    expect(res.body.totalMinor).toBe('3000');
    const stock = await inventoryOf(harness, owner, productId);
    expect(stock?.reserved).toBe(3);
  });

  it('rolls the whole order back when one line is unavailable (AC-06)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'orders3@a.example');
    const customer = await createCustomer(harness, owner);
    const available = await createProduct(harness, owner, { sku: 'OK-1', name: 'Available', priceMinor: '500' });
    const scarce = await createProduct(harness, owner, { sku: 'NO-1', name: 'Scarce', priceMinor: '700' });
    await receiveStock(harness, owner, available, 10);
    await receiveStock(harness, owner, scarce, 1);

    const res = await createOrder(harness, owner, {
      customerId: customer,
      items: [
        { productId: available, quantity: 2 },
        { productId: scarce, quantity: 5 },
      ],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.body.error.details.shortages[0].productId).toBe(scarce);

    // Nothing was reserved for the available line either.
    expect((await inventoryOf(harness, owner, available))?.reserved).toBe(0);
    expect((await inventoryOf(harness, owner, scarce))?.reserved).toBe(0);
    const orders = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/orders`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(orders.body.items).toHaveLength(0);
  });

  it('lets exactly one of two simultaneous orders take the last unit (AC-05)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'race@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'LAST-1', name: 'Last unit', priceMinor: '100' });
    await receiveStock(harness, owner, productId, 1);

    const [first, second] = await Promise.all([
      createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] }),
      createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const stock = await inventoryOf(harness, owner, productId);
    expect(stock).toMatchObject({ onHand: 1, reserved: 1, available: 0 });

    const movements = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/inventory/movements?productId=${productId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const reservations = movements.body.items.filter((item: { type: string }) => item.type === 'RESERVATION');
    expect(reservations).toHaveLength(1);
    expect(reservations[0].reservedDelta).toBe(1);
  });

  it('rejects an invalid state transition and a stale version (AC-11)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'state@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'S-1', name: 'Box', priceMinor: '100' });
    await receiveStock(harness, owner, productId, 5);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 1 }] });
    const orderId = order.body.id as string;

    const shipUnpaid = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/ship`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(shipUnpaid.status).toBe(409);
    expect(shipUnpaid.body.error.code).toBe('INVALID_STATE_TRANSITION');

    await pay(harness, owner, orderId);
    const stale = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/process`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toMatch(/modified by another request/);
  });

  it('releases stock exactly once on cancellation (AC-07)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'cancel@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'C-1', name: 'Chair', priceMinor: '100' });
    await receiveStock(harness, owner, productId, 4);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 2 }] });
    const orderId = order.body.id as string;

    const cancel = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/cancel`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.state).toBe('CANCELLED');
    expect((await inventoryOf(harness, owner, productId))?.reserved).toBe(0);

    const again = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/cancel`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(again.status).toBe(409);
    expect((await inventoryOf(harness, owner, productId))?.reserved).toBe(0);
  });

  it('consumes reserved and on-hand stock exactly once on shipment (AC-11)', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'ship@a.example');
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'SH-1', name: 'Lamp', priceMinor: '100' });
    await receiveStock(harness, owner, productId, 6);
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 2 }] });
    const orderId = order.body.id as string;
    await pay(harness, owner, orderId);

    await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/process`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);
    const shipped = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/ship`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);
    expect(shipped.body.state).toBe('SHIPPED');

    const stock = await inventoryOf(harness, owner, productId);
    expect(stock).toMatchObject({ onHand: 4, reserved: 0, available: 4 });

    const doubleShip = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/ship`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(doubleShip.status).toBe(409);
    expect((await inventoryOf(harness, owner, productId))?.onHand).toBe(4);

    const delivered = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders/${orderId}/deliver`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({})
      .expect(200);
    expect(delivered.body.state).toBe('DELIVERED');
  });

  it('rejects an order that references a customer from another tenant', async () => {
    const harness = createHarness();
    const alice = await createAccount(harness, 'alice3@a.example');
    const bob = await createAccount(harness, 'bob3@b.example');
    const aliceCustomer = await createCustomer(harness, alice, 'Alice Buyer');
    const bobProduct = await createProduct(harness, bob, { sku: 'B-1', name: 'Bob thing', priceMinor: '100' });
    await receiveStock(harness, bob, bobProduct, 5);
    const res = await createOrder(harness, bob, {
      customerId: aliceCustomer,
      items: [{ productId: bobProduct, quantity: 1 }],
    });
    expect(res.status).toBe(404);
  });
});
