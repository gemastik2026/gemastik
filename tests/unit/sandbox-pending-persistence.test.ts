import { afterEach, describe, expect, it, vi } from "vitest";
import { openPendingMutation, pendingMutationKeyFromEnv, sealPendingMutation } from "@/lib/sandbox/persistence";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import { runSandbox } from "@/lib/sandbox/orchestrator";

describe("sandbox pending mutation persistence", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses a dedicated server-only encryption key instead of an unrelated credential key", () => {
    const key = Buffer.alloc(32, 9);
    vi.stubEnv("SANDBOX_MUTATION_KEY_BASE64", key.toString("base64"));
    vi.stubEnv("MCP_CREDENTIAL_KEY_BASE64", "");
    expect(pendingMutationKeyFromEnv()).toEqual(key);
  });

  it.each(["", "not-valid-base64", Buffer.alloc(31, 1).toString("base64")])(
    "classifies a missing or invalid dedicated key as a safe configuration failure",
    (value) => {
      vi.stubEnv("SANDBOX_MUTATION_KEY_BASE64", value);
      expect(pendingMutationKeyFromEnv).toThrow(expect.objectContaining({
        code: "SANDBOX_CONFIGURATION_INVALID",
        message: "Sandbox runtime configuration is unavailable.",
      }));
    },
  );

  it("fails the production entry point safely before loading ports when key configuration is missing", async () => {
    vi.stubEnv("SANDBOX_MUTATION_KEY_BASE64", "");
    await expect(runSandbox({} as never)).rejects.toMatchObject({
      code: "SANDBOX_CONFIGURATION_INVALID",
      message: "Sandbox runtime configuration is unavailable.",
    });
  });

  it("round-trips canonical long and sensitive arguments through authenticated encryption", () => {
    const key = Buffer.alloc(32, 7);
    const canonical = {
      applicantName: "Rina",
      notes: "x".repeat(4_000),
      values: Array.from({ length: 75 }, (_, index) => ({ index, value: `item-${index}` })),
      apiToken: "canonical-sensitive-token",
      genericMessage: "Bearer canonical-bearer-value",
    };

    const sealed = sealPendingMutation(canonical, key, "run:institution:tool");
    expect(JSON.stringify(sealed)).not.toContain("canonical-sensitive-token");
    expect(JSON.stringify(sealed)).not.toContain("canonical-bearer-value");
    expect(openPendingMutation(sealed, key, "run:institution:tool")).toEqual(canonical);
    expect(() => openPendingMutation(sealed, key, "different-run")).toThrow("pending mutation authentication failed");

    const trace = JSON.stringify(sanitizeTrace(canonical));
    expect(trace).not.toContain("canonical-sensitive-token");
    expect(trace).not.toContain("canonical-bearer-value");
    expect(trace).not.toContain("item-74");
  });
});
