import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordOf, textOf } from "../../src/common/value";
import {
  AiPlaneParseError,
  deriveChatParseWorkspaceKey,
  deriveKnowledgeParseWorkspaceKey,
  parseDocumentWithAiPlane,
  sanitizeParseFilename,
} from "../../src/workers/ai-plane-parse";
import { parseJson } from "../helpers/runtime";

const SIGNING_SECRET = Buffer.alloc(32, 7).toString("base64");
const TOKEN = "t".repeat(40);
const PDF = new TextEncoder().encode("%PDF-1.7\nisi dokumen uji\n");
const CHECKSUM = createHash("sha256").update(PDF).digest("hex");
const WORKSPACE = deriveChatParseWorkspaceKey("11111111-1111-4111-8111-111111111111");

afterEach(() => {
  vi.unstubAllGlobals();
});

function baseConfig(pollIntervalsMs: number[] = [0]) {
  return {
    baseUrl: "http://adapter:19621",
    token: TOKEN,
    signingSecret: SIGNING_SECRET,
    timeoutMs: 5_000,
    pollIntervalsMs,
  };
}

function metadataFrom(body: Uint8Array): Record<string, string> {
  const text = new TextDecoder().decode(body);
  const match = /\{"parseJobKey":.*?\}\r\n/.exec(text);
  if (!match) throw new Error("metadata missing");
  const metadata = recordOf(parseJson(match[0]));
  return { parseJobKey: textOf(metadata["parseJobKey"]) };
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestBodyBytes(init?: RequestInit): Uint8Array {
  const body = init?.body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  throw new Error("request body must be binary");
}

function statusResponse(parseJobKey: string, status: string, failure?: unknown) {
  return new Response(
    JSON.stringify({
      apiVersion: "1",
      parseJobKey,
      status,
      replayed: false,
      failure: failure ?? null,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("AI Plane parse transport", () => {
  it("derives distinct workspace keys from verified owner context", () => {
    const knowledge = deriveKnowledgeParseWorkspaceKey({
      secret: SIGNING_SECRET,
      knowledgeSpaceId: "22222222-2222-4222-8222-222222222222",
    });
    expect(knowledge).toMatch(/^[a-f0-9]{64}$/);
    expect(knowledge).not.toBe(
      deriveKnowledgeParseWorkspaceKey({
        secret: SIGNING_SECRET,
        knowledgeSpaceId: "33333333-3333-4333-8333-333333333333",
      }),
    );
    expect(() =>
      deriveKnowledgeParseWorkspaceKey({ secret: "bad", knowledgeSpaceId: "x" }),
    ).toThrow(AiPlaneParseError);
  });

  it("sanitizes metadata filenames", () => {
    expect(sanitizeParseFilename("../../etc/passwd", "application/pdf")).toBe(".._.._etc_passwd");
    expect(sanitizeParseFilename("..", "application/pdf")).toBe("document.pdf");
    expect(sanitizeParseFilename("", "text/plain")).toBe("document.txt");
    expect(sanitizeParseFilename("a".repeat(300), "application/pdf")).toHaveLength(180);
  });

  it("retries create with the same idempotency key and new nonce, then validates manifest and cleans up", async () => {
    const markdown = "# Hasil\n\nKonten PDF yang valid dari MinerU.\n";
    const markdownBytes = new TextEncoder().encode(markdown);
    const markdownChecksum = createHash("sha256").update(markdownBytes).digest("hex");
    let parseJobKey = "";
    let attempts = 0;
    const calls: Array<{ method: string; url: string; nonce: string; idempotency: string }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = requestUrl(input);
        const method = init?.method ?? "GET";
        const headers = new Headers(init?.headers);
        calls.push({
          method,
          url,
          nonce: headers.get("x-gemastik-nonce") ?? "",
          idempotency: headers.get("idempotency-key") ?? "",
        });
        if (method === "POST") {
          const body = requestBodyBytes(init);
          parseJobKey = metadataFrom(body)["parseJobKey"] ?? "";
          expect(headers.get("x-gemastik-workspace-key")).toBe(WORKSPACE);
          expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
          expect(headers.get("x-gemastik-signature")).toMatch(/^v1=[a-f0-9]{64}$/);
          attempts += 1;
          if (attempts === 1) throw new TypeError("connection reset");
          return statusResponse(parseJobKey, "queued").clone();
        }
        if (method === "GET" && url.endsWith(`/parse-jobs/${parseJobKey}`)) {
          return statusResponse(parseJobKey, "completed");
        }
        if (method === "GET" && url.endsWith(`/parse-jobs/${parseJobKey}/manifest`)) {
          return jsonResponse({
            apiVersion: "1",
            parseJobKey,
            parserVersion: "mineru4-basic-torch-cuda-v1",
            pipelineVersion: "a".repeat(64),
            inputChecksum: CHECKSUM,
            markdownChecksum,
            canonicalMediaType: "application/pdf",
            sectionCount: 1,
            statistics: {
              textLength: markdown.length,
              headingCount: 1,
              tableCount: 0,
              formulaCount: 0,
              visualDescriptionCount: 0,
            },
            artifacts: { markdown: "markdown", derivative: null },
            warnings: [],
            expiresAt: "2026-12-24T00:00:00+00:00",
          });
        }
        if (method === "GET" && url.endsWith(`/parse-jobs/${parseJobKey}/artifacts/markdown`)) {
          return new Response(markdownBytes, {
            status: 200,
            headers: { "content-type": "text/markdown; charset=utf-8" },
          });
        }
        if (method === "DELETE") {
          return jsonResponse({
            apiVersion: "1",
            parseJobKey,
            status: "deleted",
            replayed: false,
            failure: null,
          });
        }
        throw new Error(`unexpected ${method} ${url}`);
      }),
    );

    const result = await parseDocumentWithAiPlane(baseConfig(), {
      workspaceKey: WORKSPACE,
      profile: "chat-fast",
      filename: "../../chat.pdf",
      mediaType: "application/pdf",
      bytes: PDF,
      expectedPipelineVersion: "a".repeat(64),
    });

    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.markdown).toBe(markdown);
      expect(result.manifest.parserVersion).toBe("mineru4-basic-torch-cuda-v1");
    }
    const creates = calls.filter((call) => call.method === "POST");
    expect(creates).toHaveLength(2);
    expect(creates[0]?.idempotency).toBe(creates[1]?.idempotency);
    expect(creates[0]?.idempotency).not.toBe("");
    expect(creates[0]?.nonce).not.toBe(creates[1]?.nonce);
    const cleanup = calls.find((call) => call.method === "DELETE");
    expect(cleanup?.url).toContain(`/parse-jobs/${parseJobKey}`);
    expect(new Set(calls.map((call) => call.nonce)).size).toBe(calls.length);
  });

  it("reports quality floor distinctly and always deletes the job", async () => {
    let deleted = false;
    let parseJobKey = "";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const url = requestUrl(input);
        const method = init?.method ?? "GET";
        if (method === "POST") {
          parseJobKey = metadataFrom(requestBodyBytes(init))["parseJobKey"] ?? "";
          return statusResponse(parseJobKey, "queued");
        }
        if (method === "GET") {
          return statusResponse(parseJobKey, "failed", {
            code: "QUALITY_FLOOR_NOT_MET",
            retryable: false,
          });
        }
        if (method === "DELETE") {
          deleted = true;
          return statusResponse(parseJobKey, "deleted");
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    const result = await parseDocumentWithAiPlane(baseConfig(), {
      workspaceKey: WORKSPACE,
      profile: "knowledge",
      filename: "scan.pdf",
      mediaType: "application/pdf",
      bytes: PDF,
    });
    expect(result).toEqual({ status: "quality_floor_not_met", markdown: null });
    expect(deleted).toBe(true);
  });

  it("rejects markdown checksum mismatch before returning content", async () => {
    let parseJobKey = "";
    let deleted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "POST") {
          parseJobKey = metadataFrom(requestBodyBytes(init))["parseJobKey"] ?? "";
          return statusResponse(parseJobKey, "completed");
        }
        const url = requestUrl(_input);
        if (url.endsWith("/manifest")) {
          return jsonResponse({
            apiVersion: "1",
            parseJobKey,
            parserVersion: "mineru4-basic-torch-cuda-v1",
            pipelineVersion: "b".repeat(64),
            inputChecksum: CHECKSUM,
            markdownChecksum: "c".repeat(64),
            canonicalMediaType: "application/pdf",
            sectionCount: 0,
            statistics: {
              textLength: 10,
              headingCount: 0,
              tableCount: 0,
              formulaCount: 0,
              visualDescriptionCount: 0,
            },
            artifacts: { markdown: "markdown", derivative: null },
            warnings: [],
            expiresAt: "2026-12-24T00:00:00+00:00",
          });
        }
        if (url.endsWith("/artifacts/markdown")) {
          return new Response("# Isi\n", {
            status: 200,
            headers: { "content-type": "text/markdown" },
          });
        }
        if (method === "DELETE") {
          deleted = true;
          return statusResponse(parseJobKey, "deleted");
        }
        throw new Error(url);
      }),
    );
    await expect(
      parseDocumentWithAiPlane(baseConfig(), {
        workspaceKey: WORKSPACE,
        profile: "chat-fast",
        filename: "chat.pdf",
        mediaType: "application/pdf",
        bytes: PDF,
      }),
    ).rejects.toMatchObject({ code: "FAST_PARSER_INVALID_RESPONSE", retryable: false });
    expect(deleted).toBe(true);
  });

  it("propagates retryable terminal failure immediately without polling again", async () => {
    let parseJobKey = "";
    let polls = 0;
    let deleted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "POST") {
          parseJobKey = metadataFrom(requestBodyBytes(init))["parseJobKey"] ?? "";
          return statusResponse(parseJobKey, "queued");
        }
        if (method === "DELETE") {
          deleted = true;
          return statusResponse(parseJobKey, "deleted");
        }
        polls += 1;
        return statusResponse(parseJobKey, "failed", {
          code: "PARSER_UNAVAILABLE",
          retryable: true,
        });
      }),
    );
    await expect(
      parseDocumentWithAiPlane(baseConfig([1]), {
        workspaceKey: WORKSPACE,
        profile: "chat-fast",
        filename: "chat.pdf",
        mediaType: "application/pdf",
        bytes: PDF,
      }),
    ).rejects.toMatchObject({ code: "PARSER_UNAVAILABLE", retryable: true });
    expect(polls).toBe(1);
    expect(deleted).toBe(true);
  });

  it("fails as unavailable when credentials are missing without touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      parseDocumentWithAiPlane(
        { baseUrl: "http://adapter:19621", token: "", signingSecret: SIGNING_SECRET },
        {
          workspaceKey: WORKSPACE,
          profile: "chat-fast",
          filename: "chat.pdf",
          mediaType: "application/pdf",
          bytes: PDF,
        },
      ),
    ).rejects.toMatchObject({ code: "PARSER_UNAVAILABLE", retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps total polling timeout and still attempts cleanup", async () => {
    let parseJobKey = "";
    let deleted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "POST") {
          parseJobKey = metadataFrom(requestBodyBytes(init))["parseJobKey"] ?? "";
          return statusResponse(parseJobKey, "parsing");
        }
        if (method === "DELETE") {
          deleted = true;
          return statusResponse(parseJobKey, "deleted");
        }
        return statusResponse(parseJobKey, "parsing");
      }),
    );
    await expect(
      parseDocumentWithAiPlane(
        { ...baseConfig([20]), timeoutMs: 60 },
        {
          workspaceKey: WORKSPACE,
          profile: "chat-fast",
          filename: "chat.pdf",
          mediaType: "application/pdf",
          bytes: PDF,
        },
      ),
    ).rejects.toMatchObject({ code: "PROCESSING_TIMEOUT", retryable: true });
    expect(deleted).toBe(true);
  });
});
