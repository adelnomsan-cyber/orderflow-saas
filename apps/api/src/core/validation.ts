import type { ZodType } from 'zod';
import { DomainError } from '@orderflow/domain';

/** One place where a Zod failure becomes a 422 with field paths, never a 500. */
export function parse<T>(schema: ZodType<T>, value: unknown, what = 'request'): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DomainError('VALIDATION_FAILED', `Invalid ${what}`, {
      issues: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return result.data;
}
