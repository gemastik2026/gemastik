import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invalidateServerToolsCache: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@openai/agents", () => ({
  invalidateServerToolsCache: mocks.invalidateServerToolsCache,
}));

async function freshModule() {
  vi.resetModules();
  return import("@/lib/gov-agent/runtime-cache");
}

describe("gov-agent runtime cache invalidation", () => {
  beforeEach(() => {
    mocks.invalidateServerToolsCache.mockReset();
  });

  it("invalidates the SDK tools-list cache for every registered runtime MCP server", async () => {
    const { registerGovAgentMcpServer, invalidateGovAgentRuntimeCache } = await freshModule();
    registerGovAgentMcpServer("institution-mcp-connection-a");
    registerGovAgentMcpServer("institution-mcp-connection-b");

    invalidateGovAgentRuntimeCache();

    expect(mocks.invalidateServerToolsCache).toHaveBeenCalledWith("institution-mcp-connection-a");
    expect(mocks.invalidateServerToolsCache).toHaveBeenCalledWith("institution-mcp-connection-b");
  });

  it("is a no-op when no runtime MCP server has been registered yet", async () => {
    const { invalidateGovAgentRuntimeCache } = await freshModule();
    invalidateGovAgentRuntimeCache();
    expect(mocks.invalidateServerToolsCache).not.toHaveBeenCalled();
  });
});
