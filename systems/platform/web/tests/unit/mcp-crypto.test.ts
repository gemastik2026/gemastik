import { describe, expect, it } from "vitest";
import {
  decryptCredential,
  encryptCredential,
  fromPostgresBytea,
  toPostgresBytea,
} from "@/lib/mcp/crypto";

describe("MCP credential encryption", () => {
  const key = Buffer.alloc(32, 7);

  it("encrypts credentials with AES-256-GCM and decrypts only with the key", () => {
    const encrypted = encryptCredential("secret-token", key);
    expect(encrypted.ciphertext.toString("utf8")).not.toContain("secret-token");
    expect(encrypted.iv).toHaveLength(12);
    expect(encrypted.tag).toHaveLength(16);
    expect(decryptCredential(encrypted, key)).toBe("secret-token");
  });

  it("fails closed when the authentication tag is changed", () => {
    const encrypted = encryptCredential("secret-token", key);
    const tamperedTag = Buffer.from(encrypted.tag);
    tamperedTag[0] = requiredValue(tamperedTag[0]) ^ 1;
    expect(() => decryptCredential({ ...encrypted, tag: tamperedTag }, key)).toThrow(
      "credential authentication failed",
    );
  });

  it("requires a 32 byte credential key", () => {
    expect(() => encryptCredential("secret-token", Buffer.alloc(31))).toThrow(
      "MCP credential key must be exactly 32 bytes",
    );
  });

  it("round-trips encrypted credentials through the canonical PostgreSQL bytea representation", () => {
    const encrypted = encryptCredential("hosted-round-trip-token", key);
    const stored = {
      ciphertext: toPostgresBytea(encrypted.ciphertext),
      iv: toPostgresBytea(encrypted.iv),
      tag: toPostgresBytea(encrypted.tag),
    };

    expect(stored.ciphertext).toMatch(/^\\x[0-9a-f]+$/);
    expect(
      decryptCredential(
        {
          ciphertext: fromPostgresBytea(stored.ciphertext),
          iv: fromPostgresBytea(stored.iv),
          tag: fromPostgresBytea(stored.tag),
        },
        key,
      ),
    ).toBe("hosted-round-trip-token");
  });

  it("rejects non-hex database bytea values instead of decoding ambiguous base64 text", () => {
    expect(() => fromPostgresBytea("c2VjcmV0")).toThrow("MCP credential bytea value is invalid");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
