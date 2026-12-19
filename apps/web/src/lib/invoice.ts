/**
 * The printable document for one order.
 *
 * Every amount here is copied from the order the API returned: an invoice that recomputed a
 * total from the line items would sooner or later disagree with what the shop actually charged,
 * and the customer would be holding the wrong piece of paper. The only thing this module decides
 * is what to show and in which order.
 */
/**
 * The inputs are declared structurally rather than imported: this module only reads fields, and
 * keeping it free of imports lets the unit tests load it without the web bundle's aliases.
 */
export interface InvoiceOrderInput {
  number: number;
  state: string;
  currency: string;
  subtotalMinor: string;
  discountMinor: string;
  discountCode: string | null;
  totalMinor: string;
  createdAt: string;
  paidAt: string | null;
  items: {
    productId: string;
    sku: string;
    name: string;
    quantity: number;
    unitPriceMinor: string;
    lineTotalMinor: string;
  }[];
}

export interface InvoiceCustomerInput {
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
}

export interface InvoiceTenantInput {
  name: string;
}

export interface InvoiceLine {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  unitMinor: string;
  lineMinor: string;
}

export interface InvoiceDocument {
  number: string;
  currency: string;
  issuedAt: string;
  seller: string;
  buyer: string;
  buyerContact: string | null;
  lines: InvoiceLine[];
  subtotalMinor: string;
  discountMinor: string;
  discountCode: string | null;
  totalMinor: string;
  hasDiscount: boolean;
}

export function invoiceDocument(
  order: InvoiceOrderInput,
  customer: InvoiceCustomerInput | undefined,
  tenant: InvoiceTenantInput | undefined,
): InvoiceDocument {
  const contact = customer ? [customer.email, customer.phone, customer.city].filter(Boolean).join(' · ') : '';
  return {
    number: String(order.number),
    currency: order.currency,
    issuedAt: order.paidAt ?? order.createdAt,
    seller: tenant?.name ?? '',
    buyer: customer?.name ?? '',
    buyerContact: contact.length > 0 ? contact : null,
    lines: order.items.map((item) => ({
      productId: item.productId,
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitMinor: item.unitPriceMinor,
      lineMinor: item.lineTotalMinor,
    })),
    subtotalMinor: order.subtotalMinor,
    discountMinor: order.discountMinor,
    discountCode: order.discountCode,
    totalMinor: order.totalMinor,
    hasDiscount: order.discountMinor !== '0',
  };
}

/** A document is worth printing once money has moved or goods are on their way. */
export function canPrintInvoice(order: { state: string }): boolean {
  return ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(order.state);
}
