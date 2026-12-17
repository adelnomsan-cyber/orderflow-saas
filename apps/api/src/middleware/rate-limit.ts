import { DomainError } from '@orderflow/domain';
import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

/**
 * Per-IP rate limits with standard RateLimit headers. Auth routes get a tighter budget
 * than the rest of the API (spec 09 "Resource abuse").
 */
export function createRateLimiters(options: {
  windowSeconds: number;
  generalMax: number;
  authMax: number;
}): { general: RequestHandler; auth: RequestHandler } {
  const build = (limit: number): RequestHandler =>
    rateLimit({
      windowMs: options.windowSeconds * 1000,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (_req, _res, next) => {
        next(new DomainError('RATE_LIMITED', 'Too many requests; slow down and retry shortly'));
      },
    });
  return { general: build(options.generalMax), auth: build(options.authMax) };
}
