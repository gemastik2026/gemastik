import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ApiRequestError,
  assertSameOriginMutation,
  readBoundedJson,
} from "@/lib/api/request";

const APP_URL = "https://app.example";

describe("assertSameOriginMutation", () => {
  beforeEach(() => {
    vi.stubEnv("APP_URL", APP_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("passes when the Origin matches the server APP_URL origin", () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { origin: APP_URL },
    });
    expect(() => assertSameOriginMutation(request)).not.toThrow();
  });

  it("rejects a missing Origin with a stable 400", () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
    });
    expect(() => assertSameOriginMutation(request)).toThrowError(
      expect.objectContaining({ status: 400, code: "ORIGIN_MISSING" }),
    );
  });

  it("rejects a cross-site Origin with a stable 400", () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(() => assertSameOriginMutation(request)).toThrowError(
      expect.objectContaining({ status: 400, code: "ORIGIN_MISMATCH" }),
    );
  });

  it("rejects a malformed Origin with a stable 400", () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { origin: "not a url" },
    });
    expect(() => assertSameOriginMutation(request)).toThrowError(
      expect.objectContaining({ status: 400, code: "ORIGIN_MISMATCH" }),
    );
  });

  it("is an ApiRequestError", () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
    });
    try {
      assertSameOriginMutation(request);
    } catch (error) {
      expect(error).toBeInstanceOf(ApiRequestError);
    }
  });
});

describe("readBoundedJson", () => {
  it("parses a bounded application/json body", async () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "scrape" }),
    });
    await expect(readBoundedJson(request, 1024)).resolves.toEqual({ operation: "scrape" });
  });

  it("rejects a missing application/json content type with a stable 400", async () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({}),
    });
    await expect(readBoundedJson(request, 1024)).rejects.toThrowError(
      expect.objectContaining({ status: 400, code: "CONTENT_TYPE_UNSUPPORTED" }),
    );
  });

  it("rejects a missing content-type header with a stable 400", async () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    await expect(readBoundedJson(request, 1024)).rejects.toThrowError(
      expect.objectContaining({ status: 400, code: "CONTENT_TYPE_UNSUPPORTED" }),
    );
  });

  it("caps the JSON body before parsing and rejects oversized input with a stable 400", async () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blob: "x".repeat(2048) }),
    });
    await expect(readBoundedJson(request, 1024)).rejects.toThrowError(
      expect.objectContaining({ status: 400, code: "REQUEST_BODY_TOO_LARGE" }),
    );
  });

  it("allows a body that is exactly at the byte cap", async () => {
    const payload = { data: "x".repeat(1000) };
    const body = JSON.stringify(payload);
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    await expect(readBoundedJson(request, 1024)).resolves.toEqual(payload);
  });

  it("rejects malformed JSON with a stable 400", async () => {
    const request = new NextRequest(`${APP_URL}/api/workspaces/acme/scrape-jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json",
    });
    await expect(readBoundedJson(request, 1024)).rejects.toThrowError(
      expect.objectContaining({ status: 400, code: "INVALID_JSON" }),
    );
  });
});
