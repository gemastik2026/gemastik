import { describe, expect, it } from "vitest";
import {
  decryptAttachmentObject,
  encryptAttachmentObject,
  type AttachmentAad,
} from "../../src/attachments/crypto";

const key = Buffer.alloc(32, 7);
const aad: AttachmentAad = {
  conversationId: "11111111-1111-4111-8111-111111111111",
  attachmentId: "22222222-2222-4222-8222-222222222222",
  purpose: "original",
};

describe("attachment encryption", () => {
  it("round-trips AES-256-GCM ciphertext", () => {
    const plaintext = new TextEncoder().encode("rahasia pemerintah");
    const encrypted = encryptAttachmentObject(plaintext, key, aad);
    expect(encrypted.iv).toHaveLength(12);
    expect(encrypted.authenticationTag).toHaveLength(16);
    expect(Buffer.from(encrypted.ciphertext).toString()).not.toContain("rahasia");
    const decrypted = decryptAttachmentObject(encrypted, key, aad);
    expect(new TextDecoder().decode(decrypted)).toBe("rahasia pemerintah");
  });

  it("rejects a swapped attachment id (AAD binding)", () => {
    const encrypted = encryptAttachmentObject(new TextEncoder().encode("payload"), key, aad);
    expect(() =>
      decryptAttachmentObject(encrypted, key, {
        ...aad,
        attachmentId: "33333333-3333-4333-8333-333333333333",
      }),
    ).toThrow("ATTACHMENT_AUTHENTICATION_FAILED");
  });
});
