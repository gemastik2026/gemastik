import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

export type AttachmentAad = {
  conversationId: string;
  attachmentId: string;
  purpose: "original" | "artifact";
};

export type EncryptedAttachmentObject = {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authenticationTag: Uint8Array;
};

function buildAAD(input: AttachmentAad): Buffer {
  return Buffer.from(
    `${input.conversationId}\0${input.attachmentId}\0${input.purpose}`,
    "utf8",
  );
}

export function encryptAttachmentObject(
  plaintext: Uint8Array,
  key: Uint8Array,
  aad: AttachmentAad,
): EncryptedAttachmentObject {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(buildAAD(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authenticationTag = cipher.getAuthTag();
  return {
    ciphertext: new Uint8Array(ciphertext),
    iv: new Uint8Array(iv),
    authenticationTag: new Uint8Array(authenticationTag),
  };
}

export function decryptAttachmentObject(
  encrypted: EncryptedAttachmentObject,
  key: Uint8Array,
  aad: AttachmentAad,
): Uint8Array {
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(encrypted.iv));
  decipher.setAAD(buildAAD(aad));
  decipher.setAuthTag(Buffer.from(encrypted.authenticationTag));
  try {
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext)),
      decipher.final(),
    ]);
    return new Uint8Array(decrypted);
  } catch {
    throw new Error("ATTACHMENT_AUTHENTICATION_FAILED");
  }
}
