import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";

const uuid = z.uuid();

function key(secret: string) {
  const decoded = Buffer.from(secret, "base64");
  if (decoded.byteLength !== 32) throw new Error("LIGHTRAG_WORKSPACE_SECRET_INVALID");
  return decoded;
}

export function deriveWorkspaceKey(input: { secret: string; agentId: string }) {
  const agentId = uuid.parse(input.agentId);
  return createHmac("sha256", key(input.secret))
    .update(`global-agent-workspace:v1:${agentId}`)
    .digest("hex");
}

export function deriveDocumentKey(input: {
  secret: string;
  spaceKey: string;
  sourceId: string;
  revisionId: string;
  pipelineHash: string;
  ingestionId: string;
}) {
  const fields = [
    z.string().min(1).max(120).parse(input.spaceKey),
    uuid.parse(input.sourceId),
    uuid.parse(input.revisionId),
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(input.pipelineHash),
    uuid.parse(input.ingestionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`document:v4:${fields.join(":")}`)
    .digest("hex");
}

export function deriveCandidateWorkspaceKey(input: {
  secret: string;
  spaceKey: string;
  runId: string;
}) {
  const spaceKey = z.string().min(1).max(120).parse(input.spaceKey);
  const runId = uuid.parse(input.runId);
  return createHmac("sha256", key(input.secret))
    .update(`candidate:${spaceKey}:${runId}`)
    .digest("hex");
}

export function deriveCandidateDocumentKey(input: {
  secret: string;
  spaceKey: string;
  runId: string;
  revisionId: string;
}) {
  const fields = [
    z.string().min(1).max(120).parse(input.spaceKey),
    uuid.parse(input.runId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`candidate-document:v1:${fields.join(":")}`)
    .digest("hex");
}

export function deriveKnowledgeParseJobKey(input: {
  secret: string;
  spaceKey: string;
  draftId: string;
}) {
  const fields = [z.string().min(1).max(120).parse(input.spaceKey), uuid.parse(input.draftId)];
  return createHmac("sha256", key(input.secret))
    .update(`knowledge-parse:v1:${fields.join(":")}`)
    .digest("hex");
}
