import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assertNoSensitiveValue, sanitizeTrace } from "@/lib/mcp/sanitize";

describe("sanitizeTrace", () => {
  it("recursively redacts secrets while retaining safe diagnostic metadata", () => {
    expect(
      sanitizeTrace({ authorization: "Bearer x", nested: { password: "x", ok: "yes" } }),
    ).toEqual({ authorization: "[REDACTED]", nested: { password: "[REDACTED]", ok: "yes" } });
  });

  it("is JSON-safe and bounded for circular, deep and large traces", () => {
    const circular: Record<string, unknown> = { token: "never-return" };
    circular["self"] = circular;
    const trace = sanitizeTrace({
      circular,
      text: "x".repeat(2_001),
      values: Array.from({ length: 51 }, (_, index) => index),
    });
    expect(JSON.stringify(trace).length).toBeLessThanOrEqual(32 * 1024);
    expect(trace).not.toEqual(expect.objectContaining({ token: "never-return" }));
    const traceRecord = z.record(z.string(), z.unknown()).parse(trace);
    expect(z.string().parse(traceRecord["text"])).toHaveLength(2_000);
    expect(z.array(z.unknown()).parse(traceRecord["values"])).toHaveLength(50);
  });

  it("enforces its byte budget for multibyte and wide objects", () => {
    const trace = sanitizeTrace(
      Object.fromEntries(
        Array.from({ length: 500 }, (_, index) => [`k${String(index)}`, "😀".repeat(2_000)]),
      ),
    );
    expect(Buffer.byteLength(JSON.stringify(trace), "utf8")).toBeLessThanOrEqual(32 * 1024);
  });

  const markers: Record<string, string> = {
    nik: "3173010101010001",
    bearer: "Bearer contract-secret-value",
    jwt: "eyJabcdefgh.ijklmnop.qrstuvwx",
    document: "%PDF-1.4 PRIVATE-MARKER",
    prompt: "SYSTEM-PROMPT-PRIVATE-MARKER",
    transcript: "TRANSCRIPT-PRIVATE-MARKER",
  };

  it.each(Object.entries(markers))("redacts %s at any depth", (_name, marker) => {
    expect(JSON.stringify(sanitizeTrace({ payload: { value: marker } }))).not.toContain(marker);
  });

  it("assertNoSensitiveValue throws for sensitive values", () => {
    expect(() => {
      assertNoSensitiveValue({ safe: { nested: ["3173010101010001"] } });
    }).toThrow("SENSITIVE_VALUE");
  });

  it("assertNoSensitiveValue allows clean values", () => {
    expect(() => {
      assertNoSensitiveValue({ safe: { nested: ["clean data"] } });
    }).not.toThrow();
  });

  it.each(Object.entries(markers))(
    "assertNoSensitiveValue rejects %s at any depth",
    (_name, marker) => {
      expect(() => {
        assertNoSensitiveValue({ payload: { value: marker } });
      }).toThrow("SENSITIVE_VALUE");
    },
  );

  it("redacts bearer, JWT, and secret assignments inside generic string values", () => {
    const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1c2VyLTEyMyJ9", "signaturebytes"].join(".");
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
