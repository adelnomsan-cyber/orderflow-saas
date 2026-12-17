import { z } from 'zod';
import { minorAmount } from './common';

/**
 * A discount code as a person configures it. The percentage arrives as a human number (12.5) and
 * is stored in basis points (1250), so the arithmetic on the server is integer arithmetic.
 */
export const createDiscountBody = z
  .object({
    code: z.string().trim().min(2).max(32),
    kind: z.enum(['PERCENTAGE', 'FIXED_AMOUNT']),
    percent: z.number().gt(0).max(100).optional(),
    amountMinor: minorAmount.optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    minOrderMinor: minorAmount.optional(),
    usageLimit: z.number().int().min(1).max(1_000_000).optional(),
    perCustomerLimit: z.number().int().min(1).max(1_000).optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => (body.kind === 'PERCENTAGE' ? body.percent !== undefined : body.amountMinor !== undefined), {
    message: 'A percentage discount needs percent; a fixed discount needs amountMinor',
  })
  .refine((body) => !body.startsAt || !body.endsAt || new Date(body.endsAt) > new Date(body.startsAt), {
    message: 'endsAt must be after startsAt',
  });

export const updateDiscountBody = z.object({
  active: z.boolean().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  minOrderMinor: minorAmount.nullable().optional(),
  usageLimit: z.number().int().min(1).max(1_000_000).nullable().optional(),
  perCustomerLimit: z.number().int().min(1).max(1_000).nullable().optional(),
});

export const listDiscountsQuery = z.object({
  active: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});
