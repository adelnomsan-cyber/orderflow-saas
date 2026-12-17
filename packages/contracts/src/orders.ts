import { z } from 'zod';
import { minorAmount, uuid } from './common';

export const orderStateEnum = z.enum([
  'PENDING_PAYMENT',
  'PAID',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'EXPIRED',
]);

export const discountCode = z.string().trim().min(2).max(32);

export const createOrderBody = z.object({
  customerId: uuid,
  warehouseId: uuid.optional(),
  items: z
    .array(z.object({ productId: uuid, quantity: z.number().int().min(1).max(10_000) }))
    .min(1)
    .max(100),
  /** Optional discount code, applied inside the same transaction as the stock reservation. */
  discountCode: discountCode.optional(),
});

export const applyDiscountBody = z.object({ code: discountCode });

export const listOrdersQuery = z.object({
  state: orderStateEnum.optional(),
  customerId: uuid.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});

export const transitionBody = z.object({ expectedVersion: z.number().int().min(0).optional() });

export const createPaymentBody = z.object({
  provider: z.enum(['mock']).optional(),
  outcome: z.enum(['SUCCESS', 'FAILURE', 'TIMEOUT']).optional(),
});

export const createRefundBody = z.object({
  amountMinor: minorAmount,
  reason: z.string().trim().max(280).optional(),
});

export const idempotencyHeader = z.string().min(8).max(200);
