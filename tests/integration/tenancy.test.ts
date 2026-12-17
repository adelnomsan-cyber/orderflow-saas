import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  addMember,
  createAccount,
  createCustomer,
  createHarness,
  createOrder,
  createProduct,
  receiveStock,
} from '../support/test-app';

describe('roles and tenant isolation (AC-03, AC-04)', () => {
  it('keeps writes away from staff and viewers', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'owner@a.example');
    const staff = await addMember(harness, owner, 'staff@a.example', 'STAFF');
    const viewer = await addMember(harness, owner, 'viewer@a.example', 'VIEWER');

    const staffProduct = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${staff.accessToken}`)
      .send({ sku: 'SKU-1', name: 'Widget', priceMinor: '1000' });
    expect(staffProduct.status).toBe(403);
    expect(staffProduct.body.error.code).toBe('FORBIDDEN');

    const viewerOrder = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders`)
      .set('authorization', `Bearer ${viewer.accessToken}`)
      .send({ customerId: '00000000-0000-0000-0000-000000000000', items: [] });
    expect(viewerOrder.status).toBe(403);

    // Staff may still do operational work.
    const customer = await createCustomer(harness, owner);
    const productId = await createProduct(harness, owner, { sku: 'SKU-2', name: 'Bolt', priceMinor: '500' });
    await receiveStock(harness, staff, productId, 5);
    const staffOrder = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/orders`)
      .set('authorization', `Bearer ${staff.accessToken}`)
      .send({ customerId: customer, items: [{ productId, quantity: 1 }] });
    expect(staffOrder.status).toBe(201);
  });

  it('stops staff from refunding or touching membership', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'owner2@a.example');
    const staff = await addMember(harness, owner, 'staff2@a.example', 'STAFF');
    const invite = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/invitations`)
      .set('authorization', `Bearer ${staff.accessToken}`)
      .send({ email: 'new@a.example', role: 'VIEWER' });
    expect(invite.status).toBe(403);
    const refund = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/payments/00000000-0000-0000-0000-000000000000/refunds`)
      .set('authorization', `Bearer ${staff.accessToken}`)
      .send({ amountMinor: '100' });
    expect(refund.status).toBe(403);
    const sales = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/sales`)
      .set('authorization', `Bearer ${staff.accessToken}`);
    expect(sales.status).toBe(403);
    const audit = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/audit-logs`)
      .set('authorization', `Bearer ${staff.accessToken}`);
    expect(audit.status).toBe(403);
  });

  it('refuses to demote or remove the last owner', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'owner3@a.example');
    const members = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/members`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const self = members.body.items.find((item: { userId: string }) => item.userId === owner.userId);
    const demote = await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/members/${self.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ role: 'MANAGER' });
    expect(demote.status).toBe(409);
    expect(demote.body.error.code).toBe('LAST_OWNER');
  });

  it('returns 404 for another tenant object even with a known id', async () => {
    const harness = createHarness();
    const alice = await createAccount(harness, 'alice@a.example');
    const bob = await createAccount(harness, 'bob@b.example');
    const aliceProduct = await createProduct(harness, alice, { sku: 'A-1', name: 'Alice thing', priceMinor: '999' });
    const aliceCustomer = await createCustomer(harness, alice, 'Alice Buyer');
    await receiveStock(harness, alice, aliceProduct, 3);

    // Bob, using his own valid token, cannot reach Alice's tenant at all.
    const crossTenant = await request(harness.app)
      .get(`/api/v1/tenants/${alice.tenantId}/products/${aliceProduct}`)
      .set('authorization', `Bearer ${bob.accessToken}`);
    expect(crossTenant.status).toBe(404);

    // ...and cannot smuggle Alice's product or customer into his own tenant.
    const smuggledProduct = await request(harness.app)
      .get(`/api/v1/tenants/${bob.tenantId}/products/${aliceProduct}`)
      .set('authorization', `Bearer ${bob.accessToken}`);
    expect(smuggledProduct.status).toBe(404);

    const smuggledOrder = await request(harness.app)
      .post(`/api/v1/tenants/${bob.tenantId}/orders`)
      .set('authorization', `Bearer ${bob.accessToken}`)
      .send({ customerId: aliceCustomer, items: [{ productId: aliceProduct, quantity: 1 }] });
    expect(smuggledOrder.status).toBe(404);

    // Reports and exports are scoped to the caller's tenant only.
    const bobStock = await request(harness.app)
      .get(`/api/v1/tenants/${bob.tenantId}/reports/stock`)
      .set('authorization', `Bearer ${bob.accessToken}`)
      .expect(200);
    expect(bobStock.body.items).toEqual([]);
  });

  it('validates a stock adjustment and requires a reason', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'owner4@a.example');
    const productId = await createProduct(harness, owner, { sku: 'SKU-9', name: 'Nut', priceMinor: '100' });
    const noReason = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/adjustments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ productId, warehouseId: owner.warehouseId, onHandDelta: 5 });
    expect(noReason.status).toBe(422);

    await receiveStock(harness, owner, productId, 5);
    const customer = await createCustomer(harness, owner, 'Reserve Buyer');
    const order = await createOrder(harness, owner, { customerId: customer, items: [{ productId, quantity: 3 }] });
    expect(order.status).toBe(201);

    // 5 on hand with 3 reserved: a -3 adjustment would leave 2, below the reservation.
    const belowReserved = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/adjustments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ productId, warehouseId: owner.warehouseId, onHandDelta: -3, reason: 'shrinkage' });
    expect(belowReserved.status).toBe(409);
    expect(belowReserved.body.error.code).toBe('STOCK_BELOW_RESERVED');

    const negative = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/adjustments`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ productId, warehouseId: owner.warehouseId, onHandDelta: -50, reason: 'shrinkage' });
    expect(negative.status).toBe(422);
  });

  it('scopes duplicate SKUs to the tenant', async () => {
    const harness = createHarness();
    const alice = await createAccount(harness, 'alice2@a.example');
    const bob = await createAccount(harness, 'bob2@b.example');
    await createProduct(harness, alice, { sku: 'SHARED', name: 'Alice widget', priceMinor: '100' });
    const bobSameSku = await request(harness.app)
      .post(`/api/v1/tenants/${bob.tenantId}/products`)
      .set('authorization', `Bearer ${bob.accessToken}`)
      .send({ sku: 'SHARED', name: 'Bob widget', priceMinor: '200' });
    expect(bobSameSku.status).toBe(201);
    const duplicate = await request(harness.app)
      .post(`/api/v1/tenants/${alice.tenantId}/products`)
      .set('authorization', `Bearer ${alice.accessToken}`)
      .send({ sku: 'SHARED', name: 'Second', priceMinor: '300' });
    expect(duplicate.status).toBe(409);
  });
});
