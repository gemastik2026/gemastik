import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveDocumentKey, deriveWorkspaceKey } from "@/lib/lightrag/keys";

const secret = Buffer.alloc(32, 7).toString("base64");
const institutionId = "00000000-0000-4000-8000-000000000001";
const agentId = "00000000-0000-4000-8000-000000000002";
const sourceId = "00000000-0000-4000-8000-000000000003";
const revisionId = "00000000-0000-4000-8000-000000000004";

describe("opaque LightRAG keys", () => {
  it("implements the approved workspace formula exactly", () => {
    const expected = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`${institutionId}:${agentId}`)
      .digest("hex");
    expect(deriveWorkspaceKey({ secret, institutionId, agentId })).toBe(expected);
  });

  it("domain-separates stable revision document keys", () => {
    const first = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId });
    const second = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId });
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(deriveWorkspaceKey({ secret, institutionId, agentId }));
  });
});
