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

export type ValidationDetails = {
  fields: string[];
  issues: string[];
};

export const SAFE_ERROR_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "Request input is invalid",
  AUTHENTICATION_FAILED: "Upstream authentication failed",
  RATE_LIMITED: "PPID service rate limit exceeded",
  IDEMPOTENCY_CONFLICT: "Idempotency key conflicts with another request",
  NOT_FOUND: "Requested record was not found",
  TEMPORARY_FAILURE: "PPID service is temporarily unavailable",
  MUTATION_RESULT_UNKNOWN: "Mutation result is unknown; reconcile before continuing",
  RECONCILIATION_INCONSISTENT: "Reconciliation requires staff review",
  UPSTREAM_CONTRACT_INVALID: "PPID service returned an invalid response",
};

export class PpidError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly validation?: ValidationDetails,
  ) {
    super(message);
    this.name = "PpidError";
  }
}
