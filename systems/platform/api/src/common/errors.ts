export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(code);
    this.name = "AppError";
  }
}

export const errors = {
  unauthenticated: () => new AppError(401, "UNAUTHENTICATED"),
  forbidden: (code = "FORBIDDEN") => new AppError(403, code),
  notFound: (code = "NOT_FOUND") => new AppError(404, code),
  conflict: (code = "CONFLICT") => new AppError(409, code),
  badRequest: (code = "INVALID_REQUEST", details?: unknown) => new AppError(400, code, details),
  tooLarge: (code = "PAYLOAD_TOO_LARGE") => new AppError(413, code),
  internal: (code = "INTERNAL_ERROR") => new AppError(500, code),
};

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { code?: string | undefined; constraint?: string | undefined };
  if (candidate.code !== "23505") return false;
  return constraint === undefined || candidate.constraint === constraint;
}
