import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { addMember, createAccount, createCustomer, createHarness, createProduct, receiveStock } from '../support/test-app';

describe('catalog, customers and reporting', () => {
  it('filters, paginates and archives products', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'catalog@a.example');
    const category = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/categories`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Hardware' })
      .expect(201);

    for (const sku of ['AAA-1', 'AAA-2', 'BBB-1']) {
      await createProduct(harness, owner, { sku, name: `Item ${sku}`, priceMinor: '1000' });
    }
    const firstPage = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products?limit=2`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(firstPage.body.items).toHaveLength(2);
    expect(firstPage.body.nextCursor).toBeTruthy();

    const secondPage = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor)}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(secondPage.body.items).toHaveLength(1);
    expect(secondPage.body.nextCursor).toBeNull();

    const search = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products?q=aaa`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(search.body.items).toHaveLength(2);

    const created = await createProduct(harness, owner, { sku: 'CCC-1', name: 'To archive', priceMinor: '500' });
    const updated = await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/products/${created}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Renamed', priceMinor: '750', categoryId: category.body.id })
      .expect(200);
    expect(updated.body).toMatchObject({ name: 'Renamed', priceMinor: '750' });

    const archived = await request(harness.app)
      .delete(`/api/v1/tenants/${owner.tenantId}/products/${created}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(archived.body.active).toBe(false);
    expect(archived.body.archivedAt).toBeTruthy();

    const visible = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(visible.body.items.map((item: { id: string }) => item.id)).not.toContain(created);

    const withArchived = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products?includeArchived=true`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(withArchived.body.items.map((item: { id: string }) => item.id)).toContain(created);
  });

  it('rejects an unknown category and a bad product update', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'catalog2@a.example');
    const badCategory = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ sku: 'X-1', name: 'Thing', priceMinor: '100', categoryId: '11111111-1111-4111-8111-111111111111' });
    expect(badCategory.status).toBe(404);

    const product = await createProduct(harness, owner, { sku: 'X-2', name: 'Thing', priceMinor: '100' });
    const emptyPatch = await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/products/${product}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({});
    expect(emptyPatch.status).toBe(422);
  });

  it('lists and updates customers within the tenant', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'cust@a.example');
    const customerId = await createCustomer(harness, owner, 'Grace Hopper');
    const list = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/customers?q=grace`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].name).toBe('Grace Hopper');

    const updated = await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/customers/${customerId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ city: 'Alexandria', country: 'EG' })
      .expect(200);
    expect(updated.body).toMatchObject({ city: 'Alexandria', country: 'EG' });

    const fetched = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/customers/${customerId}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(fetched.body.email).toBe('grace.hopper@example.com');
  });

  it('hides revenue from staff and shows it to managers', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'dash@a.example');
    const staff = await addMember(harness, owner, 'dashstaff@a.example', 'STAFF');
    const manager = await addMember(harness, owner, 'dashmgr@a.example', 'MANAGER');

    const ownerDash = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/dashboard`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(ownerDash.body.revenueVisible).toBe(true);

    const staffDash = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/dashboard`)
      .set('authorization', `Bearer ${staff.accessToken}`)
      .expect(200);
    expect(staffDash.body.revenueVisible).toBe(false);

    const managerSales = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/sales`)
      .set('authorization', `Bearer ${manager.accessToken}`)
      .expect(200);
    expect(managerSales.body.currency).toBe('USD');
  });

  it('reports stock with product details and supports audit filters', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'stock@a.example');
    const product = await createProduct(harness, owner, { sku: 'ST-1', name: 'Stocked', priceMinor: '100' });
    await receiveStock(harness, owner, product, 7);

    const report = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/reports/stock`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(report.body.items[0]).toMatchObject({ sku: 'ST-1', onHand: 7, reserved: 0, available: 7 });

    const audit = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/audit-logs?action=inventory.adjust`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(audit.body.items).toHaveLength(1);
    expect(audit.body.items[0].metadata.reason).toBe('supplier delivery');
  });

  it('supports several workspaces per account and a second warehouse', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'multi@a.example');
    const second = await request(harness.app)
      .post('/api/v1/tenants')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Second Workspace', currency: 'EUR' })
      .expect(201);
    expect(second.body.slug).toBeTruthy();

    const tenants = await request(harness.app)
      .get('/api/v1/tenants')
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(tenants.body.items).toHaveLength(2);

    const warehouse = await request(harness.app)
      .post(`/api/v1/tenants/${owner.tenantId}/warehouses`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ code: 'overflow', name: 'Overflow warehouse' })
      .expect(201);
    expect(warehouse.body.code).toBe('OVERFLOW');

    const warehouses = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/warehouses`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(warehouses.body.items).toHaveLength(2);
  });

  it('suspends a member and blocks their access', async () => {
    const harness = createHarness();
    const owner = await createAccount(harness, 'suspend@a.example');
    const staff = await addMember(harness, owner, 'suspendstaff@a.example', 'STAFF');
    const members = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/members`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const target = members.body.items.find((item: { userId: string }) => item.userId === staff.userId);

    await request(harness.app)
      .patch(`/api/v1/tenants/${owner.tenantId}/members/${target.id}`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(200);

    const blocked = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/products`)
      .set('authorization', `Bearer ${staff.accessToken}`);
    expect(blocked.status).toBe(403);

    const invitations = await request(harness.app)
      .get(`/api/v1/tenants/${owner.tenantId}/invitations`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(invitations.body.items.length).toBeGreaterThanOrEqual(1);
  });
});
