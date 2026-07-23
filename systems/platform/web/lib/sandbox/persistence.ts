import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";

export type SealedPendingMutation = {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
};

function assertKey(key: Buffer) {
  if (key.length !== 32) throw new Error("Pending mutation key must be exactly 32 bytes");
}

function configurationError() {
  return Object.assign(new Error("Sandbox runtime configuration is unavailable."), {
    code: "SANDBOX_CONFIGURATION_INVALID",
  });
}

export function pendingMutationKeyFromEnv(value = process.env.SANDBOX_MUTATION_KEY_BASE64) {
  if (!value) throw configurationError();
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) throw configurationError();
  return key;
}

export function sealPendingMutation(
  input: Record<string, unknown>,
  key = pendingMutationKeyFromEnv(),
  context = "",
): SealedPendingMutation {
  assertKey(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const plaintext = JSON.stringify(input);
  return {
    ciphertext: Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]),
    iv,
    tag: cipher.getAuthTag(),
  };
}

export function openPendingMutation(
  sealed: SealedPendingMutation,
  key = pendingMutationKeyFromEnv(),
  context = "",
): Record<string, unknown> {
  assertKey(key);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.iv);
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(sealed.tag);
    const plaintext = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString("utf8");
    return z.record(z.string(), z.unknown()).parse(JSON.parse(plaintext));
  } catch {
    throw new Error("pending mutation authentication failed");
  }
}
