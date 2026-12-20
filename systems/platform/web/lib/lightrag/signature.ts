import "server-only";
import { createHash, createHmac } from "node:crypto";

export type SignatureInput = {
  method: string;
  path: string;
  body: Uint8Array;
  timestamp: string;
  nonce: string;
  correlationId: string;
  workspaceKey: string;
  idempotencyKey: string;
  signingSecret: string;
  serviceToken: string;
};

export type SignedHeaders = {
  Authorization: string;
  "X-Gemastik-Timestamp": string;
  "X-Gemastik-Nonce": string;
  "X-Gemastik-Correlation-Id": string;
  "X-Gemastik-Workspace-Key": string;
  "X-Gemastik-Signature": string;
  "Idempotency-Key"?: string | undefined;
};

export function canonicalSignatureInput(input: SignatureInput) {
  return [
    input.method.toUpperCase(),
    input.path,
    createHash("sha256").update(input.body).digest("hex"),
    input.timestamp,
    input.nonce,
    input.correlationId,
    input.workspaceKey,
    input.idempotencyKey,
    "1",
  ].join("\n");
}

export function signAdapterRequest(input: SignatureInput): SignedHeaders {
  const secret = Buffer.from(input.signingSecret, "base64");
  if (secret.byteLength !== 32) throw new Error("LIGHTRAG_SIGNING_SECRET_INVALID");
  const signature = createHmac("sha256", secret)
    .update(canonicalSignatureInput(input))
    .digest("hex");
  return {
    Authorization: `Bearer ${input.serviceToken}`,
    "X-Gemastik-Timestamp": input.timestamp,
    "X-Gemastik-Nonce": input.nonce,
    "X-Gemastik-Correlation-Id": input.correlationId,
    "X-Gemastik-Workspace-Key": input.workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
    ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
  };
}
