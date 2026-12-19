import { describe, expect, it } from 'vitest';
import { canPrintInvoice, invoiceDocument } from '../../apps/web/src/lib/invoice';
import type { Customer, Order, Tenant } from '../../apps/web/src/lib/types';

const order = (patch: Partial<Order> = {}): Order => ({
  id: 'order-1',
  number: 1007,
  state: 'PAID',
  currency: 'EUR',
  subtotalMinor: '5000',
  discountMinor: '0',
  discountCode: null,
  totalMinor: '5000',
  version: 3,
  customerId: 'customer-1',
  warehouseId: 'warehouse-1',
  expiresAt: '2026-12-19T10:00:00.000Z',
  createdAt: '2026-12-19T09:00:00.000Z',
  paidAt: '2026-12-19T09:05:00.000Z',
  shippedAt: null,
  deliveredAt: null,
  items: [
    { productId: 'product-1', sku: 'SKU-1', name: 'Cordless drill', quantity: 2, unitPriceMinor: '2000', lineTotalMinor: '4000' },
    { productId: 'product-2', sku: 'SKU-2', name: 'Drill bits', quantity: 1, unitPriceMinor: '1000', lineTotalMinor: '1000' },
  ],
  ...patch,
});

const customer: Customer = {
  id: 'customer-1',
  name: 'Kite Hardware',
  email: 'buyer@kite.demo',
  phone: null,
  city: 'Cairo',
  country: 'EG',
};

const tenant: Tenant = { id: 'tenant-1', name: 'Kite Hardware', slug: 'kite', currency: 'EUR' };

describe('invoice document', () => {
  it('copies the amounts the order carries instead of recomputing them', () => {
    // A total that does not equal the line sum is still the total: the invoice must show what the
    // customer was charged, not what the items would add up to today.
    const doc = invoiceDocument(order({ totalMinor: '4200', discountMinor: '800', discountCode: 'WINTER' }), customer, tenant);
    expect(doc.totalMinor).toBe('4200');
    expect(doc.subtotalMinor).toBe('5000');
    expect(doc.discountMinor).toBe('800');
    expect(doc.hasDiscount).toBe(true);
    expect(doc.discountCode).toBe('WINTER');
  });

  it('hides the discount line when there is no discount', () => {
    const doc = invoiceDocument(order(), customer, tenant);
    expect(doc.hasDiscount).toBe(false);
    expect(doc.discountCode).toBeNull();
  });

  it('keeps one row per item with the server line totals', () => {
    const doc = invoiceDocument(order(), customer, tenant);
    expect(doc.lines.map((line) => [line.sku, line.quantity, line.lineMinor])).toEqual([
      ['SKU-1', 2, '4000'],
      ['SKU-2', 1, '1000'],
    ]);
  });

  it('dates the invoice from the payment when there is one', () => {
    expect(invoiceDocument(order(), customer, tenant).issuedAt).toBe('2026-12-19T09:05:00.000Z');
    expect(invoiceDocument(order({ paidAt: null }), customer, tenant).issuedAt).toBe('2026-12-19T09:00:00.000Z');
  });

  it('joins the buyer details it has and drops the ones it does not', () => {
    expect(invoiceDocument(order(), customer, tenant).buyerContact).toBe('buyer@kite.demo · Cairo');
    const bare: Customer = { ...customer, email: null, city: null };
    expect(invoiceDocument(order(), bare, tenant).buyerContact).toBeNull();
  });

  it('offers the document once money has moved or goods are on their way', () => {
    expect(['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'].every((state) => canPrintInvoice({ state: state as Order['state'] }))).toBe(true);
    expect(['PENDING_PAYMENT', 'CANCELLED', 'EXPIRED'].some((state) => canPrintInvoice({ state: state as Order['state'] }))).toBe(false);
  });
});
