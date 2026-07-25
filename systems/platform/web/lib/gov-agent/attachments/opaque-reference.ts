import "server-only";

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_MS = 5 * 60 * 1000;
const TOKEN_VERSION = 1;

export type OpaqueReferencePayload = {
  refId: string;
  attachmentId: string;
  operation: string;
  audience: string;
};

export type CreateOpaqueReferenceInput = {
  attachmentId: string;
  operation: string;
  audience: string;
  hmacSecret: Buffer;
  nowOverride?: Date;
};

export type OpaqueReferenceToken = {
  refId: string;
  token: string;
  expiresAt: string;
};

export type ConsumeOpaqueReferenceInput = {
  token: string;
  expectedAudience: string;
  hmacSecret: Buffer;
};

const consumed = new Set<string>();

function packPayload(payload: OpaqueReferencePayload, expiresAt: string, secret: Buffer): string {
  const body = JSON.stringify({ ...payload, expiresAt, version: TOKEN_VERSION });
  const hmac = createHmac("sha256", secret).update(body).digest("hex");
  return `${Buffer.from(body).toString("base64url")}.${hmac}`;
}

function unpackPayload(token: string, secret: Buffer): { payload: OpaqueReferencePayload & { expiresAt: string }; expiresAt: Date } | null {
  const dot = token.indexOf(".");
  if (dot === -1) return null;

  const bodyB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let body: string;
  try {
    body = Buffer.from(bodyB64, "base64url").toString("utf8");
  } catch {
    return null;
  }

  const expectedSig = createHmac("sha256", secret).update(body).digest("hex");

  try {
    const sigBuf = Buffer.from(sig, "hex");
    const expectedBuf = Buffer.from(expectedSig, "hex");
    if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
  } catch {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }

  if (
    typeof parsed.refId !== "string" ||
    typeof parsed.attachmentId !== "string" ||
    typeof parsed.operation !== "string" ||
    typeof parsed.audience !== "string" ||
    typeof parsed.expiresAt !== "string"
  ) {
    return null;
  }

  return {
    payload: parsed as unknown as OpaqueReferencePayload & { expiresAt: string },
    expiresAt: new Date(parsed.expiresAt),
  };
}

export async function createOpaqueReference(
  input: CreateOpaqueReferenceInput,
): Promise<OpaqueReferenceToken> {
  const now = input.nowOverride ?? new Date();
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS);
  const refId = randomUUID();

  const payload: OpaqueReferencePayload = {
    refId,
    attachmentId: input.attachmentId,
    operation: input.operation,
    audience: input.audience,
  };

  const token = packPayload(payload, expiresAt.toISOString(), input.hmacSecret);

  return { refId, token, expiresAt: expiresAt.toISOString() };
}

export async function consumeOpaqueReference(
  input: ConsumeOpaqueReferenceInput,
): Promise<OpaqueReferencePayload | null> {
  const unpacked = unpackPayload(input.token, input.hmacSecret);
  if (!unpacked) return null;

  const { payload, expiresAt } = unpacked;

  if (payload.audience !== input.expectedAudience) {
    return null;
  }

  if (expiresAt.getTime() <= Date.now()) {
    return null;
  }

  if (consumed.has(payload.refId)) {
    return null;
  }

  consumed.add(payload.refId);

  return {
    refId: payload.refId,
    attachmentId: payload.attachmentId,
    operation: payload.operation,
    audience: payload.audience,
  };
}
