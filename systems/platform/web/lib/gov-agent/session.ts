import "server-only";

export const SESSION_TTL_MS = 24 * 60 * 60 * 1_000;

export function sessionExpiry(now = new Date()): string {
  return new Date(now.getTime() + SESSION_TTL_MS).toISOString();
}
