import { readFile } from "node:fs/promises";
import path from "node:path";

type McpConnectionConfig = {
  id: string;
  name: string;
  url: string;
  type: "streamable-http";
};

export async function loadConnectionConfig(configPath?: string): Promise<McpConnectionConfig> {
  const resolvedPath =
    configPath ?? path.resolve(import.meta.dirname ?? __dirname, "mcp-connection.json");
  const raw = await readFile(resolvedPath, "utf8");
  const config: McpConnectionConfig = JSON.parse(raw);
  if (!config.id || !config.name || !config.url || config.type !== "streamable-http") {
    throw new Error("Invalid MCP connection configuration");
  }
  return config;
}

export function toMcpConnectionSecret(config: McpConnectionConfig, institutionId?: string) {
  return {
    id: config.id,
    institutionId: institutionId ?? config.id,
    endpoint: config.url,
    referenceAdapter: false,
    authType: "none" as const,
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  };
}
