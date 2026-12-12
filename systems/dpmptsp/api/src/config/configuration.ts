import { z } from "zod";

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value && value.trim() ? value.trim() : undefined));

const boolean = z
  .string()
  .optional()
  .transform((value) => value === "true" || value === "1");

const schema = z.object({
  DATABASE_URL: z.string().min(1).default("sqlite:///./dpmptsp.db"),
  DPMPTSP_INTEGRATION_TOKEN: z.string().min(1).default("development-integration-token"),
  DPMPTSP_ADMIN_USERNAME: z.string().optional().default(""),
  DPMPTSP_ADMIN_PASSWORD: z.string().optional().default(""),
  DPMPTSP_SESSION_SECRET: z.string().min(1).default("development-session-secret-change-me-32"),
  DPMPTSP_SESSION_EXPIRE_MINUTES: z.coerce.number().int().positive().default(480),
  DPMPTSP_COOKIE_SECURE: boolean,
  DPMPTSP_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  DPMPTSP_COOKIE_DOMAIN: optionalString,
  DPMPTSP_DOCUMENT_STORAGE_DIR: z.string().min(1).default("./documents"),
  DPMPTSP_ADMIN_ORIGINS: z.string().default("http://localhost:5176"),
  DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
});

export type AppConfig = {
  databaseUrl: string;
  integrationToken: string;
  adminUsername: string;
  adminPassword: string;
  sessionSecret: string;
  sessionExpireMinutes: number;
  cookieSecure: boolean;
  cookieSameSite: "lax" | "strict" | "none";
  cookieDomain?: string;
  documentStorageDir: string;
  adminOrigins: string[];
  loginRateLimitPerMinute: number;
};

/**
 * Compose and the old FastAPI settings stored SQLite as a SQLAlchemy URL
 * (`sqlite:////data/dpmptsp.db`). better-sqlite3 expects the filesystem path,
 * so translate every supported spelling to the exact same file.
 */
export function sqlitePathFromUrl(raw: string): string {
  const url = raw.trim();
  if (url === "sqlite://" || url === "sqlite:") return ":memory:";
  if (url.startsWith("sqlite:///")) {
    const path = url.slice("sqlite:///".length);
    return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) ? path : `./${path}`;
  }
  if (url.startsWith("sqlite://")) return url.slice("sqlite://".length);
  return url;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = schema.parse(env);
  return {
    databaseUrl: sqlitePathFromUrl(parsed.DATABASE_URL),
    integrationToken: parsed.DPMPTSP_INTEGRATION_TOKEN,
    adminUsername: parsed.DPMPTSP_ADMIN_USERNAME,
    adminPassword: parsed.DPMPTSP_ADMIN_PASSWORD,
    sessionSecret: parsed.DPMPTSP_SESSION_SECRET,
    sessionExpireMinutes: parsed.DPMPTSP_SESSION_EXPIRE_MINUTES,
    cookieSecure: parsed.DPMPTSP_COOKIE_SECURE,
    cookieSameSite: parsed.DPMPTSP_COOKIE_SAMESITE,
    cookieDomain: parsed.DPMPTSP_COOKIE_DOMAIN,
    documentStorageDir: parsed.DPMPTSP_DOCUMENT_STORAGE_DIR,
    adminOrigins: parsed.DPMPTSP_ADMIN_ORIGINS.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    loginRateLimitPerMinute: parsed.DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE,
  };
}
