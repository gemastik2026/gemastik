import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deriveCandidateDocumentKey,
  deriveCandidateWorkspaceKey,
  deriveDocumentKey,
  deriveKnowledgeParseJobKey,
  deriveWorkspaceKey,
} from "@/lib/lightrag/keys";

const secret = Buffer.alloc(32, 7).toString("base64");
const agentId = "00000000-0000-4000-8000-000000000002";
const sourceId = "00000000-0000-4000-8000-000000000003";
const revisionId = "00000000-0000-4000-8000-000000000004";
const runId = "00000000-0000-4000-8000-000000000006";
const pipelineHash = "a".repeat(64);
const ingestionId = "00000000-0000-4000-8000-000000000007";
const draftId = "00000000-0000-4000-8000-000000000008";

describe("opaque LightRAG keys", () => {
  it("derives the singleton global Agent workspace without a tenant namespace", () => {
    const expected = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`global-agent-workspace:v1:${agentId}`)
      .digest("hex");
    expect(deriveWorkspaceKey({ secret, agentId })).toBe(expected);
  });

  it("domain-separates stable revision document keys", () => {
    const first = deriveDocumentKey({
      secret,
      spaceKey: "platform",
      sourceId,
      revisionId,
      pipelineHash,
      ingestionId,
    });
    const second = deriveDocumentKey({
      secret,
      spaceKey: "platform",
      sourceId,
      revisionId,
      pipelineHash,
      ingestionId,
    });
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(deriveWorkspaceKey({ secret, agentId }));
  });

  it("derives a valid opaque parse key for a knowledge draft", () => {
    const key = deriveKnowledgeParseJobKey({ secret, spaceKey: "institution-space", draftId });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(key).toBe(
      deriveKnowledgeParseJobKey({ secret, spaceKey: "institution-space", draftId }),
    );
    expect(key).not.toBe(deriveKnowledgeParseJobKey({ secret, spaceKey: "other-space", draftId }));
  });
});

it("implements the approved global candidate workspace formula exactly", () => {
  const expected = createHmac("sha256", Buffer.from(secret, "base64"))
    .update(`candidate:global:${runId}`)
    .digest("hex");
  expect(deriveCandidateWorkspaceKey({ secret, spaceKey: "global", runId })).toBe(expected);
  expect(expected).not.toBe(deriveWorkspaceKey({ secret, agentId }));
});

it("domain-separates candidate documents by run and revision", () => {
  const key = deriveCandidateDocumentKey({
    secret,
    spaceKey: "global",
    runId,
    revisionId,
  });
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(key).not.toBe(
    deriveDocumentKey({
      secret,
      spaceKey: "platform",
      sourceId,
      revisionId,
      pipelineHash,
      ingestionId,
    }),
  );
});
