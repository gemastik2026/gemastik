import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/core/config.js";

describe("loadConfig", () => {
  const validBase = {
    MCP_RUNTIME_INTERNAL_TOKEN: "a".repeat(32),
  };

  it("parses a minimal valid config with defaults", () => {
    const config = loadConfig(validBase);
    expect(config.port).toBe(3100);
    expect(config.requestTimeoutMs).toBe(30000);
    expect(config.shutdownGraceMs).toBe(10000);
    expect(config.logLevel).toBe("info");
    expect(config.internalToken).toBe("a".repeat(32));
    expect(config.ppidApiBaseUrl).toBe("http://localhost:8000");
    expect(config.ppidIntegrationToken).toBeUndefined();
    expect(config.contractsDir).toBe("./contracts");
  });

  it("parses custom values from env", () => {
    const config = loadConfig({
      MCP_RUNTIME_INTERNAL_TOKEN: "b".repeat(40),
      MCP_RUNTIME_PORT: "8080",
      MCP_RUNTIME_REQUEST_TIMEOUT_MS: "15000",
      MCP_RUNTIME_SHUTDOWN_GRACE_MS: "30000",
      MCP_RUNTIME_LOG_LEVEL: "debug",
      PPID_API_BASE_URL: "https://example.com/api",
      PPID_INTEGRATION_TOKEN: "c".repeat(32),
      CONTRACTS_DIR: "/etc/contracts",
    });
    expect(config.port).toBe(8080);
    expect(config.requestTimeoutMs).toBe(15000);
    expect(config.shutdownGraceMs).toBe(30000);
    expect(config.logLevel).toBe("debug");
    expect(config.internalToken).toBe("b".repeat(40));
    expect(config.ppidApiBaseUrl).toBe("https://example.com/api");
    expect(config.ppidIntegrationToken).toBe("c".repeat(32));
    expect(config.contractsDir).toBe("/etc/contracts");
  });

  it("rejects missing internalToken", () => {
    expect(() => loadConfig({})).toThrow();
  });

  it("rejects short internalToken (<32 chars)", () => {
    expect(() => loadConfig({ MCP_RUNTIME_INTERNAL_TOKEN: "short" })).toThrow();
  });

  it("rejects invalid port", () => {
    expect(() =>
      loadConfig({ ...validBase, MCP_RUNTIME_PORT: "0" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...validBase, MCP_RUNTIME_PORT: "100000" }),
    ).toThrow();
  });

  it("rejects invalid logLevel", () => {
    expect(() =>
      loadConfig({ ...validBase, MCP_RUNTIME_LOG_LEVEL: "verbose" }),
    ).toThrow();
  });

  it("rejects invalid URL for ppidApiBaseUrl", () => {
    expect(() =>
      loadConfig({ ...validBase, PPID_API_BASE_URL: "not-a-url" }),
    ).toThrow();
  });

  it("rejects requestTimeoutMs below 1000", () => {
    expect(() =>
      loadConfig({ ...validBase, MCP_RUNTIME_REQUEST_TIMEOUT_MS: "500" }),
    ).toThrow();
  });

  it("rejects shutdownGraceMs above 60000", () => {
    expect(() =>
      loadConfig({ ...validBase, MCP_RUNTIME_SHUTDOWN_GRACE_MS: "120000" }),
    ).toThrow();
  });
});
