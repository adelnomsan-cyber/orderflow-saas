import { z } from 'zod';
import { booleanFlag, uuid } from './common';

export const adjustStockBody = z.object({
  productId: uuid,
  warehouseId: uuid,
  onHandDelta: z.number().int().refine((value) => value !== 0, { message: 'onHandDelta must be non-zero' }),
  reason: z.string().trim().min(3).max(280),
});

export const listInventoryQuery = z.object({
  productId: uuid.optional(),
  lowStock: booleanFlag.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional(),
});

export const createWarehouseBody = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  isDefault: z.boolean().optional(),
});
