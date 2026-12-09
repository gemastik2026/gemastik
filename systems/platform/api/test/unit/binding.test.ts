import { describe, expect, it } from "vitest";
import {
  cookieAttributes,
  generateBindingToken,
  hmacBinding,
  readCookie,
} from "../../src/conversations/binding";

const keyBase64 = Buffer.alloc(32, 9).toString("base64");

describe("citizen conversation binding", () => {
  it("derives a 64-char hex HMAC for the conversation binding_hash check", () => {
    const { token, hash } = generateBindingToken(keyBase64);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hmacBinding(token, keyBase64)).toBe(hash);
  });

  it("reads the binding from a cookie header", () => {
    expect(readCookie("a=1; __Host-gov-agent=abc", "__Host-gov-agent")).toBe(
      "abc",
    );
    expect(readCookie(undefined, "__Host-gov-agent")).toBeUndefined();
  });

  it("uses HttpOnly SameSite=Lax cookies and is Secure only on HTTPS", () => {
    expect(cookieAttributes({ name: "x", secure: false, maxAgeSeconds: 60 })).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
    });
    expect(cookieAttributes({ name: "x", secure: true, maxAgeSeconds: 60 }).secure).toBe(true);
  });
});
