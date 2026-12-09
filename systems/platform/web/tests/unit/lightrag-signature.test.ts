import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalSignatureInput, signAdapterRequest } from "@/lib/lightrag/signature";

describe("LightRAG request signatures", () => {
  it("signs the complete immutable request context", () => {
    const input = {
      method: "POST",
      path: "/v1/workspaces/" + "a".repeat(64) + "/query/stream",
      body: new TextEncoder().encode('{"query":"aturan"}'),
      timestamp: "1784871000",
      nonce: "00000000-0000-4000-8000-000000000005",
      correlationId: "00000000-0000-4000-8000-000000000006",
      workspaceKey: "a".repeat(64),
      idempotencyKey: "",
      signingSecret: Buffer.alloc(32, 9).toString("base64"),
      serviceToken: "s".repeat(40),
    };
    const canonical = canonicalSignatureInput(input);
    const expected = createHmac("sha256", Buffer.from(input.signingSecret, "base64"))
      .update(canonical)
      .digest("hex");
    const headers = signAdapterRequest(input);
    expect(headers["X-Gemastik-Signature"]).toBe(`v1=${expected}`);
    expect(canonical.split("\n")).toHaveLength(9);
    expect(canonical).not.toContain(input.signingSecret);
  });
});
