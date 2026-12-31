import type { fetchWithAgent } from "../../src/common/undici-fetch";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithAgent: vi.fn<typeof fetchWithAgent>(),
}));

vi.mock("../../src/common/undici-fetch", () => ({
  fetchWithAgent: mocks.fetchWithAgent,
}));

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

describe("MCP internal production allowlist", () => {
  it("allows exact configured internal endpoint on private Docker DNS in production", async () => {
    const prepared = await prepareMcpEndpoint("http://ppid-mcp-server:8001/mcp", {
      nodeEnv: "production",
      referenceAdapter: false,
      dnsLookup: () => Promise.resolve([{ address: "172.20.0.5", family: 4 }]),
      internalAllowedEndpoints: ["http://ppid-mcp-server:8001/mcp"],
    });
    expect(prepared.endpoint.href).toBe("http://ppid-mcp-server:8001/mcp");
    await prepared.close();
  });

  it("rejects unlisted, mutated, public-resolving, loopback, and metadata internal endpoints", async () => {
    const options = {
      nodeEnv: "production",
      referenceAdapter: false,
      internalAllowedEndpoints: [
        "http://ppid-mcp-server:8001/mcp",
        "http://127.0.0.1:8001/mcp",
        "http://169.254.169.254:80/mcp",
      ],
    };
    for (const endpoint of [
      "http://dukcapil-mcp-server:8101/mcp",
      "http://ppid-mcp-server:8002/mcp",
      "http://ppid-mcp-server:8001/mcp/lain",
      "http://ppid-mcp-server:8001/mcp?x=1",
      "http://user:pass@ppid-mcp-server:8001/mcp",
    ]) {
      await expect(
        prepareMcpEndpoint(endpoint, {
          ...options,
          dnsLookup: () => Promise.resolve([{ address: "172.20.0.5", family: 4 }]),
        }),
      ).rejects.toBeInstanceOf(McpEndpointError);
    }
    await expect(
      prepareMcpEndpoint("http://ppid-mcp-server:8001/mcp", {
        ...options,
        dnsLookup: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
    await expect(
      prepareMcpEndpoint("http://ppid-mcp-server:8001/mcp", {
        ...options,
        dnsLookup: () => Promise.resolve([{ address: "169.254.169.254", family: 4 }]),
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
  });
});

describe("MCP endpoint pinned fetch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchWithAgent.mockResolvedValue(new Response(null, { status: 200 }));
  });

  it("handles fetch calls without optional init", async () => {
    const prepared = await prepareMcpEndpoint("http://127.0.0.1:8001/mcp", {
      nodeEnv: "development",
      referenceAdapter: true,
      dnsLookup: noDns,
    });

    const response = await prepared.fetch("http://127.0.0.1:8001/mcp");

    expect(response.status).toBe(200);
    const call = mocks.fetchWithAgent.mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(URL);
    expect(call?.[1]).toEqual({ redirect: "manual" });
    await prepared.close();
  });

  it("keeps request init while enforcing manual redirects", async () => {
    const prepared = await prepareMcpEndpoint("http://127.0.0.1:8001/mcp", {
      nodeEnv: "development",
      referenceAdapter: true,
      dnsLookup: noDns,
    });

    await prepared.fetch("http://127.0.0.1:8001/mcp", {
      method: "POST",
      headers: { "x-test": "1" },
    });

    const call = mocks.fetchWithAgent.mock.calls[0];
    expect(call?.[1]).toEqual({
      method: "POST",
      headers: { "x-test": "1" },
      redirect: "manual",
    });
    await prepared.close();
  });
});
