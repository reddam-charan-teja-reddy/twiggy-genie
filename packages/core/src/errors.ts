import type { ErrorEnvelope } from '../../contracts/src/index.js';

export const DOMAIN_ERROR_CODES = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  PROFILE_REQUIRED: 409,
  STALE_CART: 409,
  STALE_PREVIEW: 409,
  EXPIRED_PREVIEW: 409,
  INVALID_STEP: 409,
  REQUEST_CONFLICT: 409,
  TASK_UPDATE_REQUIRED: 409,
  CANCEL_WINDOW_CLOSED: 409,
  ALREADY_PROCESSED: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_ALLERGY: 422,
  DIET_CONFLICT: 422,
  ALLERGEN_CONFLICT: 422,
  CLOSED: 422,
  BUDGET_LIMIT: 422,
  ETA_LIMIT: 422,
  EMPTY_CART: 422,
  DESTINATION_REQUIRED: 422,
  RATE_LIMITED: 429,
  TEMPORARY_FAILURE: 503,
  COMMIT_UNKNOWN: 503,
  UNIMPLEMENTED_PORT: 503
} as const;

export type DomainErrorCode = keyof typeof DOMAIN_ERROR_CODES;

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;

  constructor(
    code: DomainErrorCode,
    message: string,
    options: { httpStatus?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DomainError';
    this.code = code;
    this.httpStatus = options.httpStatus ?? DOMAIN_ERROR_CODES[code];
    this.retryable =
      options.retryable ?? (code === 'RATE_LIMITED' || code === 'TEMPORARY_FAILURE');
  }

  toEnvelope(traceId: string): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        trace_id: traceId
      }
    };
  }
}

export function toErrorEnvelope(
  err: unknown,
  traceId: string
): { status: number; envelope: ErrorEnvelope } {
  if (err instanceof DomainError) {
    return { status: err.httpStatus, envelope: err.toEnvelope(traceId) };
  }
  return {
    status: 500,
    envelope: {
      error: {
        code: 'TEMPORARY_FAILURE',
        message: 'Unexpected internal error',
        retryable: true,
        trace_id: traceId
      }
    }
  };
}
