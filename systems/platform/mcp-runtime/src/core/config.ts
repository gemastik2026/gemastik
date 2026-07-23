import { z } from "zod";

const configSchema = z.object({
  port: z.number().int().min(1).max(65535).default(3100),
  requestTimeoutMs: z.number().int().min(1000).max(120000).default(30000),
  shutdownGraceMs: z.number().int().min(1000).max(60000).default(10000),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  internalToken: z.string().min(32),
  ppidApiBaseUrl: z.string().url().default("http://localhost:8000"),
  ppidIntegrationToken: z.string().min(32).optional(),
  contractsDir: z.string().default("./contracts"),
});

export type RuntimeConfig = {
  port: number;
  requestTimeoutMs: number;
  shutdownGraceMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  internalToken: string;
  ppidApiBaseUrl: string;
  ppidIntegrationToken?: string;
  contractsDir: string;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): RuntimeConfig {
  return configSchema.parse({
    port: env.MCP_RUNTIME_PORT ? Number(env.MCP_RUNTIME_PORT) : undefined,
    requestTimeoutMs: env.MCP_RUNTIME_REQUEST_TIMEOUT_MS
      ? Number(env.MCP_RUNTIME_REQUEST_TIMEOUT_MS)
      : undefined,
    shutdownGraceMs: env.MCP_RUNTIME_SHUTDOWN_GRACE_MS
      ? Number(env.MCP_RUNTIME_SHUTDOWN_GRACE_MS)
      : undefined,
    logLevel: env.MCP_RUNTIME_LOG_LEVEL,
    internalToken: env.MCP_RUNTIME_INTERNAL_TOKEN,
    ppidApiBaseUrl: env.PPID_API_BASE_URL,
    ppidIntegrationToken: env.PPID_INTEGRATION_TOKEN,
    contractsDir: env.CONTRACTS_DIR,
  }) as RuntimeConfig;
}
