import { describe, expect, it } from "vitest";
import {
  encryptAttachmentObject,
  decryptAttachmentObject,
} from "@/lib/gov-agent/attachments/crypto";
import type { AttachmentAad } from "@/lib/gov-agent/attachments/crypto";

describe("attachment encryption", () => {
  it("binds ciphertext to conversation, attachment, and purpose", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const aad1: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "original",
    };
    const aad2: AttachmentAad = {
      ...aad1,
      conversationId: crypto.randomUUID(),
    };

    const encrypted = encryptAttachmentObject(bytes, key, aad1);

    const decrypted = decryptAttachmentObject(encrypted, key, aad1);
    expect(decrypted).toEqual(bytes);

    expect(() => decryptAttachmentObject(encrypted, key, aad2)).toThrow(
      "ATTACHMENT_AUTHENTICATION_FAILED",
    );
  });

  it("round-trips large payload", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array(1024 * 64);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;
    const aad: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "artifact",
    };

    const encrypted = encryptAttachmentObject(bytes, key, aad);
    const decrypted = decryptAttachmentObject(encrypted, key, aad);
    expect(decrypted).toEqual(bytes);
  });

  it("fails with wrong key", () => {
    const key1 = crypto.getRandomValues(new Uint8Array(32));
    const key2 = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const aad: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "original",
    };

    const encrypted = encryptAttachmentObject(bytes, key1, aad);
    expect(() => decryptAttachmentObject(encrypted, key2, aad)).toThrow(
      "ATTACHMENT_AUTHENTICATION_FAILED",
    );
  });

  it("fails with wrong purpose", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array([9, 10, 11, 12]);
    const aad1: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "original",
    };
    const aad2: AttachmentAad = {
      ...aad1,
      purpose: "artifact",
    };

    const encrypted = encryptAttachmentObject(bytes, key, aad1);
    expect(() => decryptAttachmentObject(encrypted, key, aad2)).toThrow(
      "ATTACHMENT_AUTHENTICATION_FAILED",
    );
  });

  it("fails with wrong attachment id", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array([13, 14, 15, 16]);
    const aad1: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "original",
    };
    const aad2: AttachmentAad = {
      ...aad1,
      attachmentId: crypto.randomUUID(),
    };

    const encrypted = encryptAttachmentObject(bytes, key, aad1);
    expect(() => decryptAttachmentObject(encrypted, key, aad2)).toThrow(
      "ATTACHMENT_AUTHENTICATION_FAILED",
    );
  });

  it("does not expose key material in ciphertext", () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const bytes = new Uint8Array(256);
    const aad: AttachmentAad = {
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      purpose: "original",
    };

    const encrypted = encryptAttachmentObject(bytes, key, aad);
    const combined = Buffer.concat([
      encrypted.iv,
      encrypted.ciphertext,
      encrypted.authenticationTag,
    ]);
    const combinedStr = combined.toString("hex");
    expect(combinedStr).not.toContain(Buffer.from(key).toString("hex"));
  });
});
