import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type EncryptedCredential = {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
};

function assertKey(key: Buffer) {
  if (key.length !== 32) {
    throw new Error("MCP credential key must be exactly 32 bytes");
  }
}

export function credentialKeyFromBase64(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  assertKey(key);
  return key;
}

export function encryptCredential(
  plaintext: string,
  key: Buffer,
): EncryptedCredential {
  assertKey(key);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  return {
    ciphertext: Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]),
    iv,
    tag: cipher.getAuthTag(),
  };
}

export function decryptCredential(
  encrypted: EncryptedCredential,
  key: Buffer,
): string {
  assertKey(key);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, encrypted.iv);
    decipher.setAuthTag(encrypted.tag);
    return Buffer.concat([
      decipher.update(encrypted.ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("credential authentication failed");
  }
}
