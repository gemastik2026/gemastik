export type InstitutionErrorCode =
  | "INVALID_INPUT"
  | "AUTHENTICATION_FAILED"
  | "RATE_LIMITED"
  | "IDEMPOTENCY_CONFLICT"
  | "NOT_FOUND"
  | "TEMPORARY_FAILURE"
  | "MUTATION_RESULT_UNKNOWN"
  | "UPSTREAM_CONTRACT_INVALID";

export class InstitutionMcpError extends Error {
  constructor(
    public readonly code: InstitutionErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "InstitutionMcpError";
  }
}
