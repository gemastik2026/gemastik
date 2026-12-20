import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

type McpConnectionConfig = {
  id: string;
  name: string;
  url: string;
  type: "streamable-http";
};

const connectionConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  type: z.literal("streamable-http"),
});

export async function loadConnectionConfig(configPath?: string): Promise<McpConnectionConfig> {
  const resolvedPath = configPath ?? path.resolve(import.meta.dirname, "mcp-connection.json");
  const raw = await readFile(resolvedPath, "utf8");
  const parsed = connectionConfigSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error("Invalid MCP connection configuration");
  }
  return parsed.data;
}

export function toMcpConnectionSecret(config: McpConnectionConfig, institutionId?: string) {
  return {
    id: config.id,
    institutionId: institutionId ?? config.id,
    endpoint: config.url,
    referenceAdapter: false,
    authType: "none",
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  };
}
