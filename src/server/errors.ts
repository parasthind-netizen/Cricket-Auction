import type { ErrorCode } from '@shared/types';

const STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  PASSWORD_CHANGE_REQUIRED: 403,
  FORBIDDEN: 403,
  CSRF: 403,
  VALIDATION: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_STATE: 409,
  STALE: 409,
  BID_REJECTED: 409,
  IDEMPOTENCY_MISMATCH: 422,
  RATE_LIMITED: 429,
  PIN_REQUIRED: 401,
  EMAIL_FAILED: 502,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly reason?: string;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, opts: { reason?: string; details?: unknown } = {}) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.reason = opts.reason;
    this.details = opts.details;
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do that') => new AppError('FORBIDDEN', msg);
export const invalidState = (msg: string, reason?: string) => new AppError('INVALID_STATE', msg, { reason });
/** Shown when someone tries to change a completed event. */
export const REOPEN_HINT = 'This event is completed. Click "Reopen for corrections" (Live Control or the event page) to make changes, then end it again.';
export const validation = (msg: string, details?: unknown) => new AppError('VALIDATION', msg, { details });
