import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deriveCandidateDocumentKey,
  deriveCandidateWorkspaceKey,
  deriveDocumentKey,
  deriveWorkspaceKey,
} from "@/lib/lightrag/keys";

const secret = Buffer.alloc(32, 7).toString("base64");
const institutionId = "00000000-0000-4000-8000-000000000001";
const agentId = "00000000-0000-4000-8000-000000000002";
const sourceId = "00000000-0000-4000-8000-000000000003";
const revisionId = "00000000-0000-4000-8000-000000000004";
const runId = "00000000-0000-4000-8000-000000000006";
const pipelineHash = "a".repeat(64);
const ingestionId = "00000000-0000-4000-8000-000000000007";

describe("opaque LightRAG keys", () => {
  it("derives one workspace for the global Agent across institutions", () => {
    const expected = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`global-agent-workspace:v1:${agentId}`)
      .digest("hex");
    expect(deriveWorkspaceKey({ secret, institutionId, agentId })).toBe(expected);
    expect(deriveWorkspaceKey({
      secret,
      institutionId: "00000000-0000-4000-8000-000000000099",
      agentId,
    })).toBe(expected);
  });

  it("domain-separates stable revision document keys", () => {
    const first = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId, pipelineHash, ingestionId });
    const second = deriveDocumentKey({ secret, institutionId, agentId, sourceId, revisionId, pipelineHash, ingestionId });
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(deriveWorkspaceKey({ secret, institutionId, agentId }));
  });
});

it("implements the approved candidate workspace formula exactly", () => {
  const expected = createHmac("sha256", Buffer.from(secret, "base64"))
    .update(`candidate:${institutionId}:${runId}`)
    .digest("hex");
  expect(deriveCandidateWorkspaceKey({ secret, institutionId, runId })).toBe(expected);
  expect(expected).not.toBe(deriveWorkspaceKey({ secret, institutionId, agentId }));
});

it("domain-separates candidate documents by run and revision", () => {
  const key = deriveCandidateDocumentKey({
    secret, institutionId, runId, revisionId,
  });
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(key).not.toBe(deriveDocumentKey({
    secret, institutionId, agentId, sourceId, revisionId, pipelineHash, ingestionId,
  }));
});
