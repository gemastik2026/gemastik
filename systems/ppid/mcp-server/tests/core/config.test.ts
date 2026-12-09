import { expect, it } from "vitest";
import { loadConfig } from "../../src/core/config.js";

const valid = {
  PPID_MCP_ACCESS_TOKEN: "a".repeat(32),
  PPID_API_INTERNAL_URL: "http://ppid-api:8000",
  PPID_INTEGRATION_TOKEN: "b".repeat(32),
};

it("loads PPID MCP defaults", () => {
  expect(loadConfig(valid)).toMatchObject({
    port: 8001,
    requestTimeoutMs: 30_000,
    shutdownGraceMs: 10_000,
    accessTokens: ["a".repeat(32)],
    ppidApiInternalUrl: "http://ppid-api:8000",
    ppidIntegrationToken: "b".repeat(32),
    rateLimitPerMinute: 60,
    allowedOrigins: [],
  });
});

it("accepts an overlap token and rejects duplicate or short credentials", () => {
  expect(loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "c".repeat(32) }).accessTokens).toEqual(
    ["a".repeat(32), "c".repeat(32)],
  );
  expect(() => loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "short" })).toThrow();
  expect(() => loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "a".repeat(32) })).toThrow();
});

it.each(["MCP_RUNTIME_INTERNAL_TOKEN", "MCP_RUNTIME_PORT", "PPID_API_BASE_URL"])(
  "does not consume retired %s",
  (name) => {
    expect(() =>
      loadConfig({ ...valid, [name]: "x".repeat(40), PPID_MCP_ACCESS_TOKEN: undefined }),
    ).toThrow();
  },
);
