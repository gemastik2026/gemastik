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

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    code?: string | undefined;
    constraint?: string | undefined;
  };
  if (candidate.code !== "23505") return false;
  return constraint === undefined || candidate.constraint === constraint;
}
