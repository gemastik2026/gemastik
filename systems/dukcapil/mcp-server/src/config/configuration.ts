import { z } from "zod";

export type InstitutionMcpConfig = {
  port: number;
  requestTimeoutMs: number;
  shutdownGraceMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  accessTokens: readonly string[];
  rateLimitPerMinute: number;
  allowedOrigins: readonly string[];
  apiInternalUrl: string;
  integrationToken: string;
};

const token = z.string().min(32);
const schema = z
  .object({
    port: z.number().int().min(1).max(65_535).default(8101),
    requestTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
    shutdownGraceMs: z.number().int().min(1_000).max(60_000).default(10_000),
    logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
    accessToken: token,
    accessTokenNext: token.optional(),
    rateLimitPerMinute: z.number().int().min(1).max(10_000).default(60),
    allowedOrigins: z.array(z.url()).default([]),
    apiInternalUrl: z.url(),
    integrationToken: token,
  })
  .superRefine((value, context) => {
    if (value.accessTokenNext === value.accessToken) {
      context.addIssue({
        code: "custom",
        path: ["accessTokenNext"],
        message: "rotation token must differ",
      });
    }
  });

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): InstitutionMcpConfig {
  const parsed = schema.parse({
    port: env["DUKCAPIL_MCP_PORT"] ? Number(env["DUKCAPIL_MCP_PORT"]) : undefined,
    requestTimeoutMs: env["DUKCAPIL_MCP_REQUEST_TIMEOUT_MS"]
      ? Number(env["DUKCAPIL_MCP_REQUEST_TIMEOUT_MS"])
      : undefined,
    shutdownGraceMs: env["DUKCAPIL_MCP_SHUTDOWN_GRACE_MS"]
      ? Number(env["DUKCAPIL_MCP_SHUTDOWN_GRACE_MS"])
      : undefined,
    logLevel: env["DUKCAPIL_MCP_LOG_LEVEL"],
    accessToken: env["DUKCAPIL_MCP_ACCESS_TOKEN"],
    accessTokenNext: env["DUKCAPIL_MCP_ACCESS_TOKEN_NEXT"] || undefined,
    rateLimitPerMinute: env["DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE"]
      ? Number(env["DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE"])
      : undefined,
    allowedOrigins: env["DUKCAPIL_MCP_ALLOWED_ORIGINS"]
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    apiInternalUrl: env["DUKCAPIL_API_INTERNAL_URL"],
    integrationToken: env["DUKCAPIL_INTEGRATION_TOKEN"],
  });
  return {
    ...parsed,
    accessTokens: [parsed.accessToken, parsed.accessTokenNext].filter((value): value is string =>
      Boolean(value),
    ),
  };
}
