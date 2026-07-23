export type ErrorCode =
  | "INVALID_INPUT"
  | "AUTHENTICATION_FAILED"
  | "RATE_LIMITED"
  | "IDEMPOTENCY_CONFLICT"
  | "NOT_FOUND"
  | "TEMPORARY_FAILURE"
  | "MUTATION_RESULT_UNKNOWN"
  | "RECONCILIATION_INCONSISTENT"
  | "UPSTREAM_CONTRACT_INVALID";

export class PpidError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = "PpidError";
  }
}
