import { z } from "zod";

const csvOrigins = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );

const optionalText = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().optional(),
);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().positive().default(8000),

    DUKCAPIL_DATABASE_URL: z.string().min(1).default("sqlite:///./dukcapil.db"),
    DUKCAPIL_INTEGRATION_TOKEN: z.string().min(1).default("development-integration-token"),
    DUKCAPIL_ADMIN_USERNAME: z.string().default(""),
    DUKCAPIL_ADMIN_PASSWORD: z.string().default(""),
    DUKCAPIL_SESSION_SECRET: z.string().min(1).default("development-session-secret-change-me-32"),
    DUKCAPIL_SESSION_EXPIRE_MINUTES: z.coerce.number().int().positive().default(480),
    DUKCAPIL_COOKIE_SECURE: z
      .string()
      .optional()
      .transform((value) => value?.toLowerCase() === "true"),
    DUKCAPIL_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
    DUKCAPIL_COOKIE_DOMAIN: optionalText,
    DUKCAPIL_ADMIN_ORIGINS: csvOrigins.transform((origins) =>
      origins.length > 0 ? origins : ["http://localhost:5175"],
    ),
    DUKCAPIL_DOCUMENT_STORAGE_DIR: z.string().min(1).default("./documents"),
    DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  })
  .superRefine((value, context) => {
    if (Boolean(value.DUKCAPIL_ADMIN_USERNAME) !== Boolean(value.DUKCAPIL_ADMIN_PASSWORD)) {
      context.addIssue({
        code: "custom",
        path: ["DUKCAPIL_ADMIN_USERNAME"],
        message: "DUKCAPIL_ADMIN_USERNAME and DUKCAPIL_ADMIN_PASSWORD must be set together",
      });
    }
  });

export type AppConfig = z.infer<typeof schema>;

export function validateConfig(raw: Record<string, unknown>): AppConfig {
  const prepared = { ...raw };
  if (
    (prepared.DUKCAPIL_DATABASE_URL === undefined || prepared.DUKCAPIL_DATABASE_URL === "") &&
    typeof prepared.DATABASE_URL === "string" &&
    prepared.DATABASE_URL.trim() !== ""
  ) {
    prepared.DUKCAPIL_DATABASE_URL = prepared.DATABASE_URL;
  }
  const parsed = schema.safeParse(prepared);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "_root"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Dukcapil environment configuration: ${message}`);
  }
  return parsed.data;
}

/**
 * Translate the historical SQLAlchemy URL (`sqlite:////data/dukcapil.db`)
 * into the filesystem path expected by better-sqlite3.
 */
export function sqlitePath(databaseUrl: string): string {
  const value = databaseUrl.trim();
  if (value === ":memory:" || value.startsWith("file:")) return value;
  if (value.startsWith("sqlite:///")) return value.slice("sqlite:///".length);
  if (value.startsWith("sqlite://")) return value.slice("sqlite://".length);
  return value;
}
