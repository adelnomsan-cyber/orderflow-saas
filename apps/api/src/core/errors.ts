import { DomainError, type DomainErrorCode } from '@orderflow/domain';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from './logger';

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}

const STATUS_FOR: Record<string, number> = {
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INSUFFICIENT_STOCK: 409,
  INVALID_STATE_TRANSITION: 409,
  STOCK_BELOW_RESERVED: 409,
  RESERVATION_EXPIRED: 409,
  REFUND_EXCEEDS_CAPTURED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  LAST_OWNER: 409,
  TENANT_MISMATCH: 404,
  RATE_LIMITED: 429,
  PRECONDITION_FAILED: 412,
  DISCOUNT_NOT_FOUND: 404,
  DISCOUNT_INACTIVE: 409,
  DISCOUNT_NOT_STARTED: 409,
  DISCOUNT_EXPIRED: 409,
  DISCOUNT_MINIMUM_NOT_MET: 422,
  DISCOUNT_EXHAUSTED: 409,
  DISCOUNT_CUSTOMER_LIMIT: 409,
  DISCOUNT_ALREADY_APPLIED: 409,
  DISCOUNT_ZERO_TOTAL: 422,
  INTERNAL: 500,
};

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.requestId ?? 'unknown' },
  } satisfies ErrorBody);
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const requestId = req.requestId ?? 'unknown';
    if (res.headersSent) return;
    if (DomainError.isDomainError(error)) {
      const status = error.httpStatus ?? STATUS_FOR[error.code] ?? 500;
      if (status >= 500) logger.error({ err: error, requestId }, 'domain error with 5xx status');
      res.status(status).json({
        error: { code: error.code, message: error.message, requestId, details: error.details },
      } satisfies ErrorBody);
      return;
    }
    if (isBodyParserError(error)) {
      res.status(400).json({
        error: { code: 'MALFORMED_BODY', message: 'Request body could not be parsed', requestId },
      } satisfies ErrorBody);
      return;
    }
    // Never leak an internal message or stack to the client; log it with the request id.
    logger.error({ err: error, requestId }, 'unhandled error');
    res.status(500).json({
      error: { code: 'INTERNAL', message: 'An unexpected error occurred', requestId },
    } satisfies ErrorBody);
  };
}

function isBodyParserError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'type' in error && (error as { type?: string }).type === 'entity.parse.failed';
}

export function unauthenticated(message = 'Authentication required'): DomainError {
  return new DomainError('UNAUTHENTICATED', message);
}

export type { DomainErrorCode };
