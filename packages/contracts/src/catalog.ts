import { z } from 'zod';
import { booleanFlag, minorAmount, uuid } from './common';

export const createProductBody = z.object({
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'sku may only contain letters, digits, dot, dash and underscore'),
  name: z.string().trim().min(1).max(200),
  priceMinor: minorAmount,
  categoryId: uuid.optional(),
});

export const updateProductBody = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    priceMinor: minorAmount.optional(),
    categoryId: uuid.nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'nothing to update' });

export const listProductsQuery = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: uuid.optional(),
  includeArchived: booleanFlag.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});

export const createCategoryBody = z.object({ name: z.string().trim().min(1).max(120) });

export const createCustomerBody = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().email().max(320).optional(),
  phone: z.string().trim().max(40).optional(),
  line1: z.string().trim().max(200).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.string().length(2).toUpperCase().optional(),
});

export const updateCustomerBody = createCustomerBody.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: 'nothing to update' },
);
