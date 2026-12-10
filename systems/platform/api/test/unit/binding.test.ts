import { describe, expect, it } from "vitest";
import {
  cookieAttributes,
  generateBindingToken,
  hmacBinding,
  readCookie,
} from "../../src/conversations/binding";
import { isSecureAppUrl, validateConfig } from "../../src/config/configuration";

const keyBase64 = Buffer.alloc(32, 9).toString("base64");

function citizenCookie(appUrl: string) {
  const config = validateConfig({ APP_URL: appUrl });
  return {
    name: config.CITIZEN_COOKIE_NAME,
    attributes: cookieAttributes({
      name: config.CITIZEN_COOKIE_NAME,
      secure: isSecureAppUrl(config.APP_URL),
      maxAgeSeconds: 60,
    }),
  };
}

describe("citizen conversation binding", () => {
  it("derives a 64-char hex HMAC for the conversation binding_hash check", () => {
    const { token, hash } = generateBindingToken(keyBase64);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hmacBinding(token, keyBase64)).toBe(hash);
  });

  it("reads the binding from a cookie header", () => {
    expect(readCookie("a=1; __Host-gov-agent=abc", "__Host-gov-agent")).toBe("abc");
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

  it("pairs the plain cookie name with non-Secure attributes on local HTTP", () => {
    expect(citizenCookie("http://localhost:3000")).toMatchObject({
      name: "gov-agent",
      attributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: false,
        path: "/",
      },
    });
  });

  it("pairs the __Host- cookie name with Secure attributes on HTTPS", () => {
    expect(citizenCookie("https://gov-agent.example")).toMatchObject({
      name: "__Host-gov-agent",
      attributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        path: "/",
      },
    });
  });
});
