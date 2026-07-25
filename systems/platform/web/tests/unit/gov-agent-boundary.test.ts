import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const componentSource = readFileSync("components/gov-agent.tsx", "utf8");
const dialogSource = readFileSync("components/gov-agent/dialog.tsx", "utf8");
const clientSource = readFileSync("components/gov-agent/client.ts", "utf8");
const platformSource = readFileSync("lib/mcp/endpoint-policy.ts", "utf8")
  + readFileSync("lib/mcp/gateway.ts", "utf8")
  + readFileSync("lib/mcp/service.ts", "utf8");

describe("Gov-Agent server/client boundary", () => {
  it("keeps server runtime imports out of client components", () => {
    expect(componentSource).not.toContain('from "@/lib/gov-agent"');
    expect(dialogSource).not.toContain('from "@/lib/gov-agent"');
    expect(clientSource).toContain("fetch(");
  });

  it("removes platform MCP server knowledge", () => {
    expect(existsSync(resolve("lib/mcp/builtin.ts"))).toBe(false);
    expect(platformSource).not.toMatch(
      /PLATFORM_MCP_RUNTIME_URL|PLATFORM_MCP_INTERNAL_TOKEN/,
    );
  });
});

describe("MCP endpoint security boundary", () => {
  it.each([
    "http://169.254.169.254/mcp",
    "http://10.0.0.1/mcp",
    "http://192.168.1.1/mcp",
  ])("blocks private addresses in production: %s", async (endpoint) => {
    const { validateMcpEndpoint } = await import("@/lib/mcp/endpoint-policy");
    await expect(validateMcpEndpoint(endpoint, {
      nodeEnv: "production",
      referenceAdapter: false,
    })).rejects.toThrow();
  });

  it("allows only the exact aggregate-development ppid-mcp-server:8001/mcp", async () => {
    const { validateMcpEndpoint } = await import("@/lib/mcp/endpoint-policy");
    const dnsLookup = vi.fn().mockResolvedValue([{ address: "172.20.0.5", family: 4 }]);
    const opts = {
      nodeEnv: "development",
      referenceAdapter: false,
      allowAggregateDevelopment: true,
      dnsLookup,
    };

    await expect(validateMcpEndpoint("http://ppid-mcp-server:8001/mcp", opts))
      .resolves.toBeInstanceOf(URL);

    await expect(validateMcpEndpoint("http://ppid-mcp-server:8001/mcp/ppid", opts))
      .rejects.toThrow();
    await expect(validateMcpEndpoint("http://ppid-api:8000/integration/v1/statistics", opts))
      .rejects.toThrow();
    await expect(validateMcpEndpoint("http://127.0.0.1:8001/mcp", opts))
      .rejects.toThrow();
  });
});


