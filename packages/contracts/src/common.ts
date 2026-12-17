import { z } from 'zod';

/** Money crosses the wire as a decimal integer string in minor units (spec 04). */
export const minorAmount = z
  .union([z.string().regex(/^\d{1,19}$/, 'amount must be a decimal integer string'), z.number().int().nonnegative()])
  .transform((value) => (typeof value === 'number' ? String(value) : value));

export const isoCurrency = z.string().regex(/^[A-Z]{3}$/, 'currency must be a 3-letter ISO code');

export const uuid = z.string().uuid();

/**
 * A boolean that arrives as text, which is how query strings and environment variables carry
 * one. z.coerce.boolean() is wrong for this: it follows JavaScript truthiness, so the string
 * "false" would come out true. Only the words below are accepted, case-insensitive.
 */
export const booleanFlag = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .refine((value) => ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(value), {
    message: 'expected a boolean (true or false)',
  })
  .transform((value) => ['true', '1', 'yes', 'on'].includes(value));

export const paginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(512).optional(),
});

export const idParam = z.object({ id: uuid });

export const errorResponse = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    details: z.unknown().optional(),
  }),
});

export type PaginationQuery = z.infer<typeof paginationQuery>;
