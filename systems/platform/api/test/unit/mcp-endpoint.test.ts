import { describe, expect, it } from "vitest";
import { McpEndpointError, prepareMcpEndpoint } from "../../src/mcp/mcp.endpoint";

const noDns = () => Promise.resolve([]);

describe("MCP endpoint policy", () => {
  it("rejects plain HTTP endpoints outside development reference mode", async () => {
    await expect(
      prepareMcpEndpoint("http://example.com/mcp", {
        nodeEnv: "production",
        referenceAdapter: false,
        dnsLookup: noDns,
      }),
    ).rejects.toBeInstanceOf(McpEndpointError);
  });

  it("rejects loopback even in development unless it is the reference adapter", async () => {
    await expect(
      prepareMcpEndpoint("https://localhost/mcp", {
        nodeEnv: "development",
        referenceAdapter: false,
        dnsLookup: noDns,
      }),
    ).rejects.toMatchObject({ code: "MCP_LOOPBACK_FORBIDDEN" });
  });

  it("accepts the pinned development reference adapter", async () => {
    const prepared = await prepareMcpEndpoint("http://127.0.0.1:8001/mcp", {
      nodeEnv: "development",
      referenceAdapter: true,
      dnsLookup: noDns,
    });
    expect(prepared.endpoint.href).toBe("http://127.0.0.1:8001/mcp");
    await prepared.close();
  });

  it("rejects private DNS answers in production", async () => {
    await expect(
      prepareMcpEndpoint("https://mcp.example.com/mcp", {
        nodeEnv: "production",
        referenceAdapter: false,
        dnsLookup: () => Promise.resolve([{ address: "10.0.0.5", family: 4 }]),
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
  });
});
