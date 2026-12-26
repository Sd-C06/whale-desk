export type ErrorCode =
  | "INVALID_ARGUMENT" | "UNAUTHORIZED" | "FORBIDDEN_BINDING" | "SESSION_BUSY" | "CONFLICT"
  | "AMBIGUOUS_TARGET" | "BUDGET_EXCEEDED" | "UPSTREAM_UNAVAILABLE" | "STORAGE_ERROR";

export class DafeiyuError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, retryable: boolean, details?: Record<string, unknown>) {
    super(message);
    this.name = "DafeiyuError";
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

export function invalid(message: string): never {
  throw new DafeiyuError("INVALID_ARGUMENT", message, false);
}
