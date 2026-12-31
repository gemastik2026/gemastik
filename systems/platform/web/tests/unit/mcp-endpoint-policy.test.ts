import type { fetchWithAgent } from "@/lib/undici-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithAgent: vi.fn<typeof fetchWithAgent>(),
}));

vi.mock("@/lib/undici-fetch", () => ({
  fetchWithAgent: mocks.fetchWithAgent,
}));

import {
  McpEndpointError,
  mcpEndpointOptions,
  prepareMcpEndpoint,
  validateMcpEndpoint,
} from "@/lib/mcp/endpoint-policy";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("mcpEndpointOptions", () => {
  it("sets allowAggregateDevelopment only when both conditions are met", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PLATFORM_MCP_AGGREGATE_DEV", "true");
    const opts = mcpEndpointOptions(false);
    expect(opts.allowAggregateDevelopment).toBe(true);
  });

  it("does not set allowAggregateDevelopment in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PLATFORM_MCP_AGGREGATE_DEV", "true");
    const opts = mcpEndpointOptions(false);
    expect(opts.allowAggregateDevelopment).toBe(false);
  });

  it("does not set allowAggregateDevelopment when flag is not set", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PLATFORM_MCP_AGGREGATE_DEV", "");
    const opts = mcpEndpointOptions(false);
    expect(opts.allowAggregateDevelopment).toBe(false);
  });
});

describe("internal production MCP allowlist", () => {
  it("reads comma-separated internal endpoints from environment", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(
      "MCP_INTERNAL_ALLOWED_ENDPOINTS",
      "http://ppid-mcp-server:8001/mcp, http://dukcapil-mcp-server:8101/mcp",
    );
    const opts = mcpEndpointOptions(false);
    expect(opts.internalAllowedEndpoints).toEqual([
      "http://ppid-mcp-server:8001/mcp",
      "http://dukcapil-mcp-server:8101/mcp",
    ]);
  });

  it("allows only exact configured internal endpoint resolving to private network in production", async () => {
    const options = {
      nodeEnv: "production",
      referenceAdapter: false,
      internalAllowedEndpoints: ["http://dukcapil-mcp-server:8101/mcp"],
      dnsLookup: () => Promise.resolve([{ address: "172.20.0.8", family: 4 }]),
    };
    await expect(
      validateMcpEndpoint("http://dukcapil-mcp-server:8101/mcp", options),
    ).resolves.toMatchObject({ hostname: "dukcapil-mcp-server", port: "8101" });
    await expect(
      validateMcpEndpoint("http://ppid-mcp-server:8001/mcp", options),
    ).rejects.toBeInstanceOf(McpEndpointError);
    await expect(
      validateMcpEndpoint("http://dukcapil-mcp-server:8101/mcp", {
        ...options,
        dnsLookup: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
    await expect(
      validateMcpEndpoint("http://dukcapil-mcp-server:8101/mcp", {
        ...options,
        dnsLookup: () => Promise.resolve([{ address: "169.254.169.254", family: 4 }]),
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
  });
});

describe("validateMcpEndpoint", () => {
  it("only allows the explicitly configured development reference adapter loopback endpoint", async () => {
    await expect(
      validateMcpEndpoint("http://127.0.0.1:3100/mcp", {
        nodeEnv: "production",
        referenceAdapter: true,
      }),
    ).rejects.toMatchObject({ code: "MCP_LOOPBACK_FORBIDDEN" });
    await expect(
      validateMcpEndpoint("http://127.0.0.1:3100/mcp", {
        nodeEnv: "development",
        referenceAdapter: false,
      }),
    ).rejects.toMatchObject({ code: "MCP_LOOPBACK_FORBIDDEN" });
    await expect(
      validateMcpEndpoint("http://127.0.0.1:3100/mcp", {
        nodeEnv: "development",
        referenceAdapter: true,
      }),
    ).resolves.toMatchObject({ protocol: "http:" });
  });

  it("blocks hostname resolutions to reserved addresses before a handshake", async () => {
    const dnsLookup = vi.fn().mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    await expect(
      validateMcpEndpoint("https://mcp.example.go.id/mcp", {
        nodeEnv: "production",
        referenceAdapter: false,
        dnsLookup,
      }),
    ).rejects.toMatchObject({ code: "MCP_PRIVATE_ADDRESS" });
  });

  it("bounds DNS resolution by the operation deadline", async () => {
    vi.useFakeTimers();
    const validation = validateMcpEndpoint("https://mcp.example.go.id/mcp", {
      nodeEnv: "production",
      referenceAdapter: false,
      timeoutMs: 5_000,
      dnsLookup: () => new Promise(() => undefined),
    });
    const rejection = expect(validation).rejects.toMatchObject({ code: "MCP_DNS_TIMEOUT" });

    await vi.advanceTimersByTimeAsync(4_999);
    let settled = false;
    void validation.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await rejection;
  });

  it("rejects credentials, fragments, and non-default ports", async () => {
    await expect(
      validateMcpEndpoint("https://user:pass@mcp.example.go.id/mcp", {
        nodeEnv: "production",
        referenceAdapter: false,
      }),
    ).rejects.toMatchObject({ code: "MCP_URL_CREDENTIALS" });
    await expect(
      validateMcpEndpoint("https://mcp.example.go.id/mcp#secret", {
        nodeEnv: "production",
        referenceAdapter: false,
      }),
    ).rejects.toMatchObject({ code: "MCP_URL_FRAGMENT" });
    await expect(
      validateMcpEndpoint("https://mcp.example.go.id:8443/mcp", {
        nodeEnv: "production",
        referenceAdapter: false,
      }),
    ).rejects.toMatchObject({ code: "MCP_PORT_FORBIDDEN" });
  });

  it("allows the exact aggregate-development endpoint", async () => {
    const privateDockerDns = vi.fn().mockResolvedValue([{ address: "172.20.0.5", family: 4 }]);
    const aggregateOptions = {
      nodeEnv: "development",
      referenceAdapter: false,
      allowAggregateDevelopment: true,
      dnsLookup: privateDockerDns,
    };

    await expect(
      validateMcpEndpoint("http://ppid-mcp-server:8001/mcp", aggregateOptions),
    ).resolves.toMatchObject({ hostname: "ppid-mcp-server", port: "8001", pathname: "/mcp" });
  });

  it("rejects endpoints that deviate from the exact aggregate-development pattern", async () => {
    const privateDockerDns = vi.fn().mockResolvedValue([{ address: "172.20.0.5", family: 4 }]);
    const aggregateOptions = {
      nodeEnv: "development",
      referenceAdapter: false,
      allowAggregateDevelopment: true,
      dnsLookup: privateDockerDns,
    };

    for (const endpoint of [
      "http://ppid-mcp-server:8001/mcp/ppid",
      "http://ppid-api:8000/integration/v1/statistics",
      "http://127.0.0.1:8001/mcp",
    ]) {
      await expect(validateMcpEndpoint(endpoint, aggregateOptions)).rejects.toBeInstanceOf(
        McpEndpointError,
      );
    }
  });
});

describe("prepared MCP endpoint fetch", () => {
  it("handles fetch calls without optional init", async () => {
    mocks.fetchWithAgent.mockResolvedValue(new Response(null, { status: 200 }));
    const prepared = await prepareMcpEndpoint("https://mcp.example.go.id/mcp", {
      nodeEnv: "production",
      referenceAdapter: false,
      dnsLookup: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
    });

    const response = await prepared.fetch("https://mcp.example.go.id/mcp");

    expect(response.status).toBe(200);
    const call = mocks.fetchWithAgent.mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(URL);
    expect(call?.[1]).toEqual({ redirect: "manual" });
    await prepared.close();
  });

  it("keeps request init while enforcing manual redirects", async () => {
    mocks.fetchWithAgent.mockResolvedValue(new Response(null, { status: 200 }));
    const prepared = await prepareMcpEndpoint("https://mcp.example.go.id/mcp", {
      nodeEnv: "production",
      referenceAdapter: false,
      dnsLookup: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
    });

    await prepared.fetch("https://mcp.example.go.id/mcp", {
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
