import { createHmac } from "node:crypto";

function signingKey(secret: string): Buffer {
  const decoded = Buffer.from(secret, "base64");
  if (decoded.byteLength !== 32) throw new Error("LIGHTRAG_WORKSPACE_SECRET_INVALID");
  return decoded;
}

function digest(secret: string, purpose: string, fields: string[]): string {
  return createHmac("sha256", signingKey(secret))
    .update(`${purpose}:${fields.join(":")}`)
    .digest("hex");
}

export function deriveKnowledgeSpaceWorkspaceKey(input: {
  secret: string;
  knowledgeSpaceId: string;
}): string {
  return digest(input.secret, "knowledge-space-workspace:v1", [input.knowledgeSpaceId]);
}

export function deriveKnowledgeGenerationWorkspaceKey(input: {
  secret: string;
  knowledgeSpaceId: string;
  generationId: string;
}): string {
  return digest(input.secret, "knowledge-generation-workspace:v1", [
    input.knowledgeSpaceId,
    input.generationId,
  ]);
}

export function deriveKnowledgeDocumentKey(input: {
  secret: string;
  knowledgeSpaceId: string;
  sourceId: string;
  revisionId: string;
}): string {
  return digest(input.secret, "knowledge-generation-document:v1", [
    input.knowledgeSpaceId,
    input.sourceId,
    input.revisionId,
  ]);
}

export function deriveKnowledgeIndexWorkspaceKey(input: {
  secret: string;
  knowledgeSpaceId: string;
}): string {
  return digest(input.secret, "knowledge-index-workspace:v2", [input.knowledgeSpaceId]);
}
