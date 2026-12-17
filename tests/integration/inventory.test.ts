import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createAccount, createHarness, createProduct, receiveStock } from '../support/test-app';

/**
 * Warehouse transfers (P2, FR-10). The point of these tests is atomicity: a transfer either moves
 * every line in both warehouses and writes both ledger rows, or it changes nothing at all.
 */
const harness = () => createHarness();

const createWarehouse = async (h: ReturnType<typeof harness>, account: { accessToken: string; tenantId: string }, code: string) => {
  const created = await request(h.app)
    .post(`/api/v1/tenants/${account.tenantId}/warehouses`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .send({ code, name: `Warehouse ${code}` });
  expect(created.status).toBe(201);
  return created.body.id as string;
};

const levels = async (
  h: ReturnType<typeof harness>,
  account: { accessToken: string; tenantId: string },
): Promise<Record<string, number>> => {
  const rows = await request(h.app)
    .get(`/api/v1/tenants/${account.tenantId}/inventory?limit=100`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .expect(200);
  const out: Record<string, number> = {};
  for (const row of rows.body.items as { warehouseId: string; productId: string; onHand: number }[]) {
    out[`${row.warehouseId}:${row.productId}`] = row.onHand;
  }
  return out;
};

const movementsFor = async (
  h: ReturnType<typeof harness>,
  account: { accessToken: string; tenantId: string },
  productId: string,
): Promise<{ type: string; onHandDelta: number; transferId: string | null }[]> => {
  const rows = await request(h.app)
    .get(`/api/v1/tenants/${account.tenantId}/inventory/movements?productId=${productId}&limit=50`)
    .set('authorization', `Bearer ${account.accessToken}`)
    .expect(200);
  return rows.body.items as { type: string; onHandDelta: number; transferId: string | null }[];
};

describe('warehouse transfer', () => {
  it('moves stock between warehouses and writes both sides of the ledger', async () => {
    const h = harness();
    const owner = await createAccount(h, 'transfer@a.example');
    const target = await createWarehouse(h, owner, 'WH2');
    const productId = await createProduct(h, owner, { sku: 'TR-1', name: 'Moved widget', priceMinor: '1000' });
    await receiveStock(h, owner, productId, 10);

    const moved = await request(h.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/transfers`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ fromWarehouseId: owner.warehouseId, toWarehouseId: target, items: [{ productId, quantity: 4 }], reason: 'rebalance' });
    expect(moved.status).toBe(201);
    const transferId = moved.body.transferId as string;

    const after = await levels(h, owner);
    expect(after[`${owner.warehouseId}:${productId}`]).toBe(6);
    expect(after[`${target}:${productId}`]).toBe(4);

    const ledger = await movementsFor(h, owner, productId);
    const out = ledger.find((row) => row.type === 'TRANSFER_OUT');
    const into = ledger.find((row) => row.type === 'TRANSFER_IN');
    expect(out).toMatchObject({ onHandDelta: -4, transferId });
    expect(into).toMatchObject({ onHandDelta: 4, transferId });
  });

  it('changes nothing when a later line is short', async () => {
    const h = harness();
    const owner = await createAccount(h, 'short@a.example');
    const target = await createWarehouse(h, owner, 'WH2');
    const plenty = await createProduct(h, owner, { sku: 'TR-2', name: 'Plenty', priceMinor: '1000' });
    const scarce = await createProduct(h, owner, { sku: 'TR-3', name: 'Scarce', priceMinor: '1000' });
    await receiveStock(h, owner, plenty, 10);
    await receiveStock(h, owner, scarce, 1);

    const before = await levels(h, owner);
    const failed = await request(h.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/transfers`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({
        fromWarehouseId: owner.warehouseId,
        toWarehouseId: target,
        items: [
          { productId: plenty, quantity: 5 },
          { productId: scarce, quantity: 3 },
        ],
      });
    expect(failed.status).toBe(409);
    expect(failed.body.error.code).toBe('INSUFFICIENT_STOCK');

    // Neither warehouse changed, and no ledger row from this attempt survived.
    expect(await levels(h, owner)).toEqual(before);
    const scarceLedger = await movementsFor(h, owner, scarce);
    expect(scarceLedger.some((row) => row.type === 'TRANSFER_OUT' || row.type === 'TRANSFER_IN')).toBe(false);
    const plentyLedger = await movementsFor(h, owner, plenty);
    expect(plentyLedger.some((row) => row.type === 'TRANSFER_OUT' || row.type === 'TRANSFER_IN')).toBe(false);
  });

  it('refuses a transfer to the same warehouse, and duplicate lines for one product', async () => {
    const h = harness();
    const owner = await createAccount(h, 'bad@a.example');
    const productId = await createProduct(h, owner, { sku: 'TR-4', name: 'Widget', priceMinor: '1000' });
    await receiveStock(h, owner, productId, 5);

    const same = await request(h.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/transfers`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({ fromWarehouseId: owner.warehouseId, toWarehouseId: owner.warehouseId, items: [{ productId, quantity: 1 }] });
    expect(same.status).toBe(422);

    const duplicate = await request(h.app)
      .post(`/api/v1/tenants/${owner.tenantId}/inventory/transfers`)
      .set('authorization', `Bearer ${owner.accessToken}`)
      .send({
        fromWarehouseId: owner.warehouseId,
        toWarehouseId: await createWarehouse(h, owner, 'WH3'),
        items: [
          { productId, quantity: 1 },
          { productId, quantity: 2 },
        ],
      });
    expect(duplicate.status).toBe(422);
  });
});
