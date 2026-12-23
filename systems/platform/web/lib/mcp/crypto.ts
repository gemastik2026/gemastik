import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EncryptedCredential } from "./types";

function assertKey(key: Buffer) {
  if (key.length !== 32) throw new Error("MCP credential key must be exactly 32 bytes");
}

export function credentialKeyFromEnv(value = process.env["MCP_CREDENTIAL_KEY_BASE64"]): Buffer {
  if (!value) throw new Error("MCP_CREDENTIAL_KEY_BASE64 is required");
  const key = Buffer.from(value, "base64");
  assertKey(key);
  return key;
}

export function encryptCredential(plaintext: string, key: Buffer): EncryptedCredential {
  assertKey(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  return {
    ciphertext: Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]),
    iv,
    tag: cipher.getAuthTag(),
  };
}

export function decryptCredential(encrypted: EncryptedCredential, key: Buffer): string {
  assertKey(key);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, encrypted.iv, { authTagLength: 16 });
    decipher.setAuthTag(encrypted.tag);
    return Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new Error("credential authentication failed");
  }
}

export function toPostgresBytea(value: Buffer): string {
  return `\\x${value.toString("hex")}`;
}

export function fromPostgresBytea(value: string): Buffer {
  if (!/^\\x(?:[0-9a-fA-F]{2})*$/.test(value))
    throw new Error("MCP credential bytea value is invalid");
  return Buffer.from(value.slice(2), "hex");
}
