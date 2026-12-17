/**
 * Domain error taxonomy. Domain and application layers throw DomainError; the HTTP
 * layer is the only place that turns them into a response body (spec 09 "Response
 * standards"). The domain never imports Express.
 */
export type DomainErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INSUFFICIENT_STOCK'
  | 'INVALID_STATE_TRANSITION'
  | 'STOCK_BELOW_RESERVED'
  | 'RESERVATION_EXPIRED'
  | 'REFUND_EXCEEDS_CAPTURED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'IDEMPOTENCY_IN_PROGRESS'
  | 'LAST_OWNER'
  | 'TENANT_MISMATCH'
  | 'RATE_LIMITED'
  | 'PRECONDITION_FAILED'
  | 'DISCOUNT_NOT_FOUND'
  | 'DISCOUNT_INACTIVE'
  | 'DISCOUNT_NOT_STARTED'
  | 'DISCOUNT_EXPIRED'
  | 'DISCOUNT_MINIMUM_NOT_MET'
  | 'DISCOUNT_EXHAUSTED'
  | 'DISCOUNT_CUSTOMER_LIMIT'
  | 'DISCOUNT_ALREADY_APPLIED'
  | 'DISCOUNT_ZERO_TOTAL'
  | 'INTERNAL';

const STATUS: Record<DomainErrorCode, number> = {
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

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: DomainErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.httpStatus = STATUS[code];
    this.details = details;
  }

  static isDomainError(value: unknown): value is DomainError {
    return value instanceof DomainError;
  }
}

export const httpStatusFor = (code: DomainErrorCode): number => STATUS[code];

export const validationFailed = (message: string, details?: Record<string, unknown>) =>
  new DomainError('VALIDATION_FAILED', message, details);
export const notFound = (message = 'Resource not found') => new DomainError('NOT_FOUND', message);
export const forbidden = (message = 'Insufficient role for this operation') =>
  new DomainError('FORBIDDEN', message);
export const conflict = (message: string, details?: Record<string, unknown>) =>
  new DomainError('CONFLICT', message, details);
