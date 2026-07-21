import { describe, expect, it } from "vitest";
import { sanitizeTrace } from "@/lib/mcp/sanitize";

describe("sanitizeTrace", () => {
  it("recursively redacts secrets while retaining safe diagnostic metadata", () => {
    expect(sanitizeTrace({ authorization: "Bearer x", nested: { password: "x", ok: "yes" } }))
      .toEqual({ authorization: "[REDACTED]", nested: { password: "[REDACTED]", ok: "yes" } });
  });

  it("is JSON-safe and bounded for circular, deep and large traces", () => {
    const circular: Record<string, unknown> = { token: "never-return" };
    circular.self = circular;
    const trace = sanitizeTrace({ circular, text: "x".repeat(2_001), values: Array.from({ length: 51 }, (_, index) => index) });
    expect(JSON.stringify(trace).length).toBeLessThanOrEqual(32 * 1024);
    expect(trace).not.toEqual(expect.objectContaining({ token: "never-return" }));
    expect((trace as { text: string }).text).toHaveLength(2_000);
    expect((trace as { values: unknown[] }).values).toHaveLength(50);
  });

  it("enforces its byte budget for multibyte and wide objects", () => {
    const trace = sanitizeTrace(Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`k${index}`, "😀".repeat(2_000)])));
    expect(Buffer.byteLength(JSON.stringify(trace), "utf8")).toBeLessThanOrEqual(32 * 1024);
  });

  it("redacts bearer, JWT, and secret assignments inside generic string values", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.signaturebytes";
    const trace = sanitizeTrace({
      message: `request failed; Bearer generic-bearer-value; jwt ${jwt}; token=generic-token-value; upstream remains useful`,
    });
    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain("generic-bearer-value");
    expect(serialized).not.toContain(jwt);
    expect(serialized).not.toContain("generic-token-value");
    expect(serialized).toContain("upstream remains useful");
  });
});
