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
  agentId: string;
}) {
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
    z.string().regex(/^[a-f0-9]{64}$/).parse(input.pipelineHash),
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

export function deriveSessionWorkspaceKey(input: {
  secret: string;
  conversationId: string;
}) {
  const conversationId = uuid.parse(input.conversationId);
  return createHmac("sha256", key(input.secret))
    .update(`session-workspace:v1:${conversationId}`)
    .digest("hex");
}

export function deriveSessionDocumentKey(input: {
  secret: string;
  conversationId: string;
  attachmentId: string;
}) {
  const fields = [
    uuid.parse(input.conversationId),
    uuid.parse(input.attachmentId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`session-document:v1:${fields.join(":")}`)
    .digest("hex");
}

export function deriveScrapeIndexWorkspaceKey(input: {
  secret: string;
  spaceKey: string;
  jobId: string;
}) {
  const spaceKey = z.string().min(1).max(120).parse(input.spaceKey);
  return createHmac("sha256", key(input.secret))
    .update(`scrape-index:v2:${spaceKey}:${uuid.parse(input.jobId)}`)
    .digest("hex");
}

export function deriveScrapeIndexDocumentKey(input: {
  secret: string;
  spaceKey: string;
  jobId: string;
  resultId: string;
}) {
  const spaceKey = z.string().min(1).max(120).parse(input.spaceKey);
  const fields = [
    spaceKey,
    uuid.parse(input.jobId),
    uuid.parse(input.resultId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`scrape-result:v2:${fields.join(":")}`)
    .digest("hex");
}

export function deriveKnowledgeIndexWorkspaceKey(input: {
  secret: string;
  spaceKey: string;
}) {
  const spaceKey = z.string().min(1).max(120).parse(input.spaceKey);
  return createHmac("sha256", key(input.secret))
    .update(`knowledge-index:v2:${spaceKey}`)
    .digest("hex");
}

export function deriveKnowledgeIndexDocumentKey(input: {
  secret: string;
  spaceKey: string;
  sourceId: string;
  revisionId: string;
}) {
  const fields = [
    z.string().min(1).max(120).parse(input.spaceKey),
    uuid.parse(input.sourceId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`knowledge-index-document:v1:${fields.join(":")}`)
    .digest("hex");
}

export function deriveKnowledgeParseJobKey(input: {
  secret: string;
  spaceKey: string;
  draftId: string;
}) {
  const fields = [
    z.string().min(1).max(120).parse(input.spaceKey),
    uuid.parse(input.draftId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`knowledge-parse:v1:${fields.join(":")}`)
    .digest("hex");
}
