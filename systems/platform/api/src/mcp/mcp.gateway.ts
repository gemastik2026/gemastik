import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mcpEndpointOptions, prepareMcpEndpoint } from "./mcp.endpoint";
import { decryptCredential } from "./mcp.crypto";

export type McpConnectionSecret = {
  id: string;
  endpoint: string;
  referenceAdapter: boolean;
  authType: "none" | "bearer_token";
  encryptedCredential: Buffer | null;
  credentialIv: Buffer | null;
  credentialTag: Buffer | null;
};

export type DiscoveredTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capabilityMetadata?: Record<string, unknown>;
};

export type McpHealth = {
  status: "healthy" | "unhealthy";
  checkedAt: string;
  toolCount?: number;
  latencyMs?: number;
  code?: string;
};

const HEALTH_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;

async function withClient<T>(
  connection: McpConnectionSecret,
  key: Buffer,
  timeout: number,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const prepared = await prepareMcpEndpoint(
    connection.endpoint,
    mcpEndpointOptions(connection.referenceAdapter, timeout),
  );
  const bearer =
    connection.authType === "bearer_token" &&
    connection.encryptedCredential &&
    connection.credentialIv &&
    connection.credentialTag
      ? decryptCredential(
          {
            ciphertext: connection.encryptedCredential,
            iv: connection.credentialIv,
            tag: connection.credentialTag,
          },
          key,
        )
      : undefined;
  const transport = new StreamableHTTPClientTransport(prepared.endpoint, {
    fetch: prepared.fetch,
    requestInit: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  const client = new Client({ name: "govagent-platform-api", version: "0.1.0" });
  try {
    await client.connect(transport, { timeout });
    return await work(client);
  } finally {
    await client.close().catch(() => undefined);
    await prepared.close().catch(() => undefined);
  }
}

export async function discoverTools(
  connection: McpConnectionSecret,
  key: Buffer,
): Promise<{ tools: DiscoveredTool[]; health: McpHealth }> {
  const startedAt = Date.now();
  const tools: DiscoveredTool[] = [];
  let cursor: string | undefined;
  await withClient(connection, key, HEALTH_TIMEOUT_MS, async (client) => {
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema:
            tool.inputSchema && typeof tool.inputSchema === "object"
              ? (tool.inputSchema as Record<string, unknown>)
              : {},
          ...(tool._meta && typeof tool._meta === "object"
            ? { capabilityMetadata: tool._meta as Record<string, unknown> }
            : {}),
        });
        if (tools.length >= 100) break;
      }
      cursor = page.nextCursor;
    } while (cursor && tools.length < 100);
  });
  return {
    tools,
    health: {
      status: "healthy",
      checkedAt: new Date().toISOString(),
      toolCount: tools.length,
      latencyMs: Date.now() - startedAt,
    },
  };
}

export async function checkConnection(
  connection: McpConnectionSecret,
  key: Buffer,
): Promise<McpHealth> {
  const startedAt = Date.now();
  try {
    const toolCount = await withClient(
      connection,
      key,
      HEALTH_TIMEOUT_MS,
      async (client) => (await client.listTools()).tools.length,
    );
    return {
      status: "healthy",
      checkedAt: new Date().toISOString(),
      toolCount,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      status: "unhealthy",
      checkedAt: new Date().toISOString(),
      code: (error as { code?: string }).code ?? "MCP_UNAVAILABLE",
      latencyMs: Date.now() - startedAt,
    };
  }
}

export async function callTool(
  connection: McpConnectionSecret,
  key: Buffer,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return withClient(connection, key, CALL_TIMEOUT_MS, async (client) =>
    client.callTool({ name, arguments: args }),
  );
}
