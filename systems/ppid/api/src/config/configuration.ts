import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((value) => value === "true" || value === "1");

const optionalString = z.preprocess(
  (value) => (value === "" || value === undefined || value === null ? undefined : value),
  z.string().optional(),
);

const optionalPort = z.preprocess(
  (value) => (value === "" || value === undefined || value === null ? undefined : Number(value)),
  z.number().int().min(1).max(65_535).optional(),
);

const secret = z.string().min(32, "must contain at least 32 characters");

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    ENVIRONMENT: z.enum(["development", "test", "production"]).optional(),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(8000),

    DATABASE_URL: optionalString,
    POSTGRES_HOST: optionalString,
    POSTGRES_PORT: optionalPort,
    POSTGRES_DB: optionalString,
    POSTGRES_USER: optionalString,
    POSTGRES_PASSWORD: optionalString,
    PPID_POSTGRES_HOST: optionalString,
    PPID_POSTGRES_PORT: optionalPort,
    PPID_POSTGRES_DB: optionalString,
    PPID_POSTGRES_USER: optionalString,
    PPID_POSTGRES_PASSWORD: optionalString,
    DATABASE_SSL: bool.default(false),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),

    SECRET_KEY: secret,
    ACCESS_TOKEN_EXPIRE_MINUTES: z.coerce.number().int().min(1).max(10_080).default(30),

    CORS_ORIGINS: z
      .string()
      .default(
        "http://localhost:5173,http://localhost:5174,http://localhost:8000,http://localhost",
      ),
    COOKIE_SECURE: bool.default(false),
    COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("strict"),
    COOKIE_DOMAIN: optionalString,

    FIRST_ADMIN_USERNAME: optionalString,
    FIRST_ADMIN_PASSWORD: optionalString,

    UPLOAD_DIR: z.string().min(1).default("uploads"),

    PPID_INTEGRATION_TOKEN: z.preprocess(
      (value) => (value === "" || value === undefined || value === null ? undefined : value),
      z.string().min(32).optional(),
    ),
    PPID_INTEGRATION_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
    PPID_INTEGRATION_BURST: z.coerce.number().int().min(0).max(10_000).default(10),
  })
  .transform((value) => {
    const environment = value.ENVIRONMENT ?? value.NODE_ENV;
    const origins = value.CORS_ORIGINS.split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean);

    return {
      ...value,
      ENVIRONMENT: environment,
      CORS_ORIGINS: origins,
    };
  })
  .superRefine((value, context) => {
    if (value.CORS_ORIGINS.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["CORS_ORIGINS"],
        message: "at least one explicit origin is required",
      });
    }

    for (const origin of value.CORS_ORIGINS) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: `invalid origin: ${origin}`,
        });
        continue;
      }
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash ||
        origin.includes("*")
      ) {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: `origin must be an explicit http(s) origin without a path: ${origin}`,
        });
      }
    }

    if (!value.DATABASE_URL) {
      const fields = value.PPID_POSTGRES_HOST
        ? ([
            "PPID_POSTGRES_HOST",
            "PPID_POSTGRES_DB",
            "PPID_POSTGRES_USER",
            "PPID_POSTGRES_PASSWORD",
          ] as const)
        : (["POSTGRES_HOST", "POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD"] as const);
      for (const field of fields) {
        if (!value[field]) {
          context.addIssue({
            code: "custom",
            path: [field],
            message: "DATABASE_URL or all PostgreSQL connection values are required",
          });
        }
      }
    }

    if (value.ENVIRONMENT === "production") {
      if (value.CORS_ORIGINS.some((origin) => !origin.startsWith("https://"))) {
        context.addIssue({
          code: "custom",
          path: ["CORS_ORIGINS"],
          message: "production origins must use HTTPS",
        });
      }
      if (!value.COOKIE_SECURE) {
        context.addIssue({
          code: "custom",
          path: ["COOKIE_SECURE"],
          message: "must be enabled in production",
        });
      }
      if (value.COOKIE_SAMESITE !== "strict") {
        context.addIssue({
          code: "custom",
          path: ["COOKIE_SAMESITE"],
          message: "must be strict in production",
        });
      }
    }
  });

export type AppConfig = z.infer<typeof schema>;

export function databaseUrlFrom(config: AppConfig): string {
  if (config.DATABASE_URL) return config.DATABASE_URL;
  const usePpid = Boolean(config.PPID_POSTGRES_HOST);
  const host = usePpid ? config.PPID_POSTGRES_HOST : config.POSTGRES_HOST;
  const database = usePpid ? config.PPID_POSTGRES_DB : config.POSTGRES_DB;
  const user = usePpid ? config.PPID_POSTGRES_USER : config.POSTGRES_USER;
  const password = usePpid ? config.PPID_POSTGRES_PASSWORD : config.POSTGRES_PASSWORD;
  const port = usePpid ? config.PPID_POSTGRES_PORT : config.POSTGRES_PORT;
  const url = new URL("postgresql://localhost");
  url.username = encodeURIComponent(user ?? "");
  url.password = encodeURIComponent(password ?? "");
  url.hostname = host ?? "localhost";
  url.port = String(port ?? 5432);
  url.pathname = `/${database ?? ""}`;
  return url.toString();
}

export function validateConfig(raw: Record<string, unknown>): AppConfig {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "_root"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid PPID environment configuration: ${message}`);
  }

  if (parsed.data.FIRST_ADMIN_USERNAME && !parsed.data.FIRST_ADMIN_PASSWORD) {
    throw new Error(
      "Invalid PPID environment configuration: FIRST_ADMIN_USERNAME and FIRST_ADMIN_PASSWORD must be set together",
    );
  }
  if (parsed.data.FIRST_ADMIN_PASSWORD && !parsed.data.FIRST_ADMIN_USERNAME) {
    throw new Error(
      "Invalid PPID environment configuration: FIRST_ADMIN_USERNAME and FIRST_ADMIN_PASSWORD must be set together",
    );
  }

  return parsed.data;
}
