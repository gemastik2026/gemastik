import "server-only";

import { invalidateServerToolsCache } from "@openai/agents";

/**
 * Names of the Gov-Agent MCP servers built in this process. The OpenAI Agents
 * SDK keeps a module-level tools-list cache keyed by server name
 * (`institution-mcp-<connectionId>`), so a resource eligibility change must
 * clear it before the next turn or the model would keep seeing tools whose
 * owner just left the runtime.
 */
const govAgentMcpServerNames = new Set<string>();

export function registerGovAgentMcpServer(serverName: string): void {
  govAgentMcpServerNames.add(serverName);
}

/**
 * Clears the SDK's tools-list cache for every Gov-Agent MCP server built in
 * this process. Called after an institution status change so deactivated
 * institutions' tools leave the runtime and reactivation restores them.
 */
export function invalidateGovAgentRuntimeCache(): void {
  for (const serverName of [...govAgentMcpServerNames]) {
    void invalidateServerToolsCache(serverName);
  }
}
