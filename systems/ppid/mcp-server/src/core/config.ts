import { z } from "zod";

export type PpidMcpConfig = {
  port: number;
  requestTimeoutMs: number;
  shutdownGraceMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  accessTokens: readonly string[];
  rateLimitPerMinute: number;
  allowedOrigins: readonly string[];
  ppidApiInternalUrl: string;
  ppidIntegrationToken: string;
  mcpContractPath: string;
  integrationContractPath: string;
};

const token = z.string().min(32);
const schema = z
  .object({
    port: z.number().int().min(1).max(65_535).default(8001),
    requestTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
    shutdownGraceMs: z.number().int().min(1_000).max(60_000).default(10_000),
    logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
    accessToken: token,
    accessTokenNext: token.optional(),
    rateLimitPerMinute: z.number().int().min(1).max(10_000).default(60),
    allowedOrigins: z.array(z.url()).default([]),
    ppidApiInternalUrl: z.url(),
    ppidIntegrationToken: token,
    mcpContractPath: z.string().min(1).default("../../../contracts/ppid-mcp-v2.json"),
    integrationContractPath: z.string().min(1).default("../contracts/ppid-integration-v1.json"),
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

export function loadConfig(env: Record<string, string | undefined> = process.env): PpidMcpConfig {
  const parsed = schema.parse({
    port: env.PPID_MCP_PORT ? Number(env.PPID_MCP_PORT) : undefined,
    requestTimeoutMs: env.PPID_MCP_REQUEST_TIMEOUT_MS
      ? Number(env.PPID_MCP_REQUEST_TIMEOUT_MS)
      : undefined,
    shutdownGraceMs: env.PPID_MCP_SHUTDOWN_GRACE_MS
      ? Number(env.PPID_MCP_SHUTDOWN_GRACE_MS)
      : undefined,
    logLevel: env.PPID_MCP_LOG_LEVEL,
    accessToken: env.PPID_MCP_ACCESS_TOKEN,
    accessTokenNext: env.PPID_MCP_ACCESS_TOKEN_NEXT || undefined,
    rateLimitPerMinute: env.PPID_MCP_RATE_LIMIT_PER_MINUTE
      ? Number(env.PPID_MCP_RATE_LIMIT_PER_MINUTE)
      : undefined,
    allowedOrigins: env.PPID_MCP_ALLOWED_ORIGINS?.split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    ppidApiInternalUrl: env.PPID_API_INTERNAL_URL,
    ppidIntegrationToken: env.PPID_INTEGRATION_TOKEN,
    mcpContractPath: env.PPID_MCP_CONTRACT_PATH,
    integrationContractPath: env.PPID_INTEGRATION_CONTRACT_PATH,
  });
  return {
    ...parsed,
    accessTokens: [parsed.accessToken, parsed.accessTokenNext].filter((value): value is string =>
      Boolean(value),
    ),
  };
}
