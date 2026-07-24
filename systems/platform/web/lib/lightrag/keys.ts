import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";

const uuid = z.uuid();

function key(secret: string) {
  const decoded = Buffer.from(secret, "base64");
  if (decoded.byteLength !== 32) throw new Error("LIGHTRAG_WORKSPACE_SECRET_INVALID");
  return decoded;
}

export function deriveWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  agentId: string;
}) {
  const institutionId = uuid.parse(input.institutionId);
  const agentId = uuid.parse(input.agentId);
  return createHmac("sha256", key(input.secret))
    .update(`${institutionId}:${agentId}`)
    .digest("hex");
}

export function deriveDocumentKey(input: {
  secret: string;
  institutionId: string;
  agentId: string;
  sourceId: string;
  revisionId: string;
}) {
  const fields = [
    uuid.parse(input.institutionId),
    uuid.parse(input.agentId),
    uuid.parse(input.sourceId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`document:v1:${fields.join(":")}`)
    .digest("hex");
}

export function deriveCandidateWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  runId: string;
}) {
  const institutionId = uuid.parse(input.institutionId);
  const runId = uuid.parse(input.runId);
  return createHmac("sha256", key(input.secret))
    .update(`candidate:${institutionId}:${runId}`)
    .digest("hex");
}

export function deriveCandidateDocumentKey(input: {
  secret: string;
  institutionId: string;
  runId: string;
  revisionId: string;
}) {
  const fields = [
    uuid.parse(input.institutionId),
    uuid.parse(input.runId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`candidate-document:v1:${fields.join(":")}`)
    .digest("hex");
}
