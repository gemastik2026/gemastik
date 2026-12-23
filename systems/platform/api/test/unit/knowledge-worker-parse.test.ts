import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordOf, textOf } from "../../src/common/value";
import { instantiate, isUnknownArray, requiredValue } from "../helpers/runtime";
import { KnowledgeWorkerService } from "../../src/workers/knowledge-worker.service";

const SPACE_ID = "10000000-0000-4000-8000-000000000001";
const SOURCE_ID = "40000000-4000-4000-8000-000000000001";
const DRAFT_ID = "50000000-0000-4000-8000-000000000001";
const JOB_ID = "70000000-0000-4000-8000-000000000001";
const SIGNING_SECRET = Buffer.alloc(32, 3).toString("base64");
const TOKEN = "t".repeat(40);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\nkonten uji\n");
const PDF_CHECKSUM = createHash("sha256").update(PDF_BYTES).digest("hex");
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const IMAGE_CHECKSUM = createHash("sha256").update(IMAGE_BYTES).digest("hex");
const PIPELINE_HASH = "d".repeat(64);
const MARKDOWN = "# Kebijakan\n\nHasil parsing MinerU GPU yang tervalidasi.\n";
const MARKDOWN_BYTES = new TextEncoder().encode(MARKDOWN);
const MARKDOWN_CHECKSUM = createHash("sha256").update(MARKDOWN_BYTES).digest("hex");

afterEach(() => {
  vi.unstubAllGlobals();
});

function parseJobKeyFrom(body: Uint8Array): string {
  const text = new TextDecoder().decode(body);
  const match = /\{"parseJobKey":"([a-f0-9]{64})"/.exec(text);
  if (!match?.[1]) throw new Error("parseJobKey not found");
  return match[1];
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

function installFetchMock(options?: {
  readonly quality?: boolean;
  readonly inputChecksum?: string;
  readonly canonicalMediaType?: string;
  readonly parserVersion?: string;
}): ReturnType<typeof vi.fn> {
  let activeParseJobKey = "";
  const inputChecksum = options?.inputChecksum ?? PDF_CHECKSUM;
  const canonicalMediaType = options?.canonicalMediaType ?? "application/pdf";
  const parserVersion = options?.parserVersion ?? "mineru4-basic-torch-cuda-v1";
  const mock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    const parseJobKey = activeParseJobKey;
    if (method === "POST") {
      activeParseJobKey = parseJobKeyFrom(requestBodyBytes(init));
      const createdKey = activeParseJobKey;
      return new Response(
        JSON.stringify({
          apiVersion: "1",
          parseJobKey: createdKey,
          status: options?.quality ? "failed" : "completed",
          replayed: false,
          failure: options?.quality ? { code: "QUALITY_FLOOR_NOT_MET", retryable: false } : null,
        }),
        { status: 202, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "GET" && url.endsWith("/manifest")) {
      return new Response(
        JSON.stringify({
          apiVersion: "1",
          parseJobKey,
          parserVersion,
          pipelineVersion: PIPELINE_HASH,
          inputChecksum,
          markdownChecksum: MARKDOWN_CHECKSUM,
          canonicalMediaType,
          sectionCount: 1,
          statistics: {
            textLength: MARKDOWN.length,
            headingCount: 1,
            tableCount: 0,
            formulaCount: 0,
            visualDescriptionCount: 0,
          },
          artifacts: { markdown: "markdown", derivative: null },
          warnings: ["peringatan uji"],
          expiresAt: "2026-12-24T00:00:00+00:00",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "GET" && url.endsWith("/artifacts/markdown")) {
      return new Response(MARKDOWN_BYTES, {
        status: 200,
        headers: { "content-type": "text/markdown" },
      });
    }
    if (method === "DELETE") {
      return new Response(
        JSON.stringify({
          apiVersion: "1",
          parseJobKey,
          status: "deleted",
          replayed: false,
          failure: null,
        }),
        { status: 202, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "GET") {
      return new Response(
        JSON.stringify({
          apiVersion: "1",
          parseJobKey,
          status: options?.quality ? "failed" : "completed",
          replayed: false,
          failure: options?.quality ? { code: "QUALITY_FLOOR_NOT_MET", retryable: false } : null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function service(
  configPatch: Record<string, unknown> = {},
  input?: {
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly checksum: string;
  },
) {
  const sourceBytes = input?.bytes ?? PDF_BYTES;
  const sourceChecksum = input?.checksum ?? PDF_CHECKSUM;
  const query = vi.fn((sql: string, _params?: unknown[]) =>
    Promise.resolve().then(() => {
      if (sql.includes("claim_knowledge_job")) {
        return [
          {
            id: JOB_ID,
            knowledge_space_id: SPACE_ID,
            source_id: SOURCE_ID,
            revision_id: null,
            draft_id: DRAFT_ID,
            operation: "parse_document",
            mapping_id: null,
            attempt: 2,
          },
        ];
      }
      if (sql.includes("from public.knowledge_parse_drafts")) {
        return [
          {
            id: DRAFT_ID,
            revision_id: null,
            original_checksum: sourceChecksum,
            review_status: "parsing",
          },
        ];
      }
      if (sql.includes("from public.knowledge_sources")) {
        return [
          {
            id: SOURCE_ID,
            knowledge_space_id: SPACE_ID,
            kind: "file",
            title: input?.mimeType === "image/png" ? "Panduan OCR.png" : "Laporan Tahunan.pdf",
            storage_path: "platform/source/source-file",
            content_text: null,
            source_url: null,
            mime_type: input?.mimeType ?? "application/pdf",
            is_active: true,
          },
        ];
      }
      if (sql.includes("from public.knowledge_spaces")) {
        return [{ owner_scope: "platform", institution_id: null }];
      }
      if (sql.includes("renew_knowledge_job_lease")) {
        return [{ renewed: true }];
      }
      return [];
    }),
  );
  const putObject = vi.fn((_input: Record<string, unknown>) => Promise.resolve(undefined));
  const getObjectBytes = vi.fn(() => Promise.resolve(sourceBytes));
  const getReadiness = vi.fn(() =>
    Promise.resolve({ status: "ready", pipelineHash: PIPELINE_HASH }),
  );
  const worker = instantiate(KnowledgeWorkerService, [
    { query },
    {
      buckets: { knowledge: "knowledge-files", scrape: "web-scrape-files" },
      putObject,
      getObjectBytes,
    },
    { getReadiness, queryStream: vi.fn() },
    {
      getOrThrow: () => ({
        WORKER_ID: "test-worker",
        WORKER_LEASE_SECONDS: 90,
        LIGHTRAG_ADAPTER_URL: "http://adapter:19621",
        LIGHTRAG_SERVICE_TOKEN: TOKEN,
        LIGHTRAG_SIGNING_SECRET: SIGNING_SECRET,
        LIGHTRAG_WORKSPACE_SECRET: undefined,
        KNOWLEDGE_GENERATION_BUILD_TIMEOUT_MS: 60_000,
        KNOWLEDGE_GENERATION_POLL_MS: 1_000,
        KNOWLEDGE_GENERATION_VERIFY_QUERY: "uji",
        ...configPatch,
      }),
    },
  ]);
  return { worker, query, putObject, getReadiness };
}

describe("KnowledgeWorkerService PDF parsing through AI Plane", () => {
  it("sends PDFs with knowledge profile and passes validated manifest fields", async () => {
    installFetchMock();
    const { worker, query, putObject, getReadiness } = service();

    await expect(worker.tick()).resolves.toBe(true);

    expect(getReadiness).toHaveBeenCalledTimes(1);
    expect(putObject).toHaveBeenCalledTimes(1);
    const put = recordOf(requiredValue(putObject.mock.calls[0]?.[0]));
    expect(put["bucket"]).toBe("knowledge-files");
    expect(textOf(put["key"])).toContain(`platform/${SOURCE_ID}/${DRAFT_ID}/parser-markdown-`);
    expect(textOf(put["key"])).toContain(JOB_ID);
    const body = put["body"];
    if (!(body instanceof Uint8Array)) throw new Error("body bukan Uint8Array");
    expect(Buffer.from(body).toString("utf8")).toBe(MARKDOWN);
    const completion = query.mock.calls.find(([sql]) => sql.includes("complete_knowledge_parse"));
    expect(completion).toBeDefined();
    const params = requiredValue(completion?.[1]);
    if (!isUnknownArray(params)) throw new Error("Parameter bukan array");
    expect(params[2]).toBe("mineru4-basic-torch-cuda-v1");
    expect(params[3]).toBe(PIPELINE_HASH);
    expect(textOf(params[4])).toContain(`platform/${SOURCE_ID}/${DRAFT_ID}/`);
    expect(params[9]).toBe("test-worker");
    const metadata = recordOf(JSON.parse(String(params[6])) as unknown);
    expect(metadata["canonicalMediaType"]).toBe("application/pdf");
    expect(metadata["parseProfile"]).toBe("knowledge");
    const statistics = recordOf(JSON.parse(String(params[7])) as unknown);
    expect(statistics["headingCount"]).toBe(1);
    expect(JSON.parse(String(params[8])) as unknown).toEqual(["peringatan uji"]);
  });

  it("sends Knowledge images through AI Plane knowledge profile and validates canonical image media type", async () => {
    installFetchMock({
      inputChecksum: IMAGE_CHECKSUM,
      canonicalMediaType: "image/png",
      parserVersion: "mineru4-basic-torch-cuda-v1+visual-ollama-v1",
    });
    const { worker, query, putObject } = service(
      {},
      { mimeType: "image/png", bytes: IMAGE_BYTES, checksum: IMAGE_CHECKSUM },
    );

    await expect(worker.tick()).resolves.toBe(true);

    expect(putObject).toHaveBeenCalledTimes(1);
    const completion = query.mock.calls.find(([sql]) => sql.includes("complete_knowledge_parse"));
    const params = requiredValue(completion?.[1]);
    if (!isUnknownArray(params)) throw new Error("Parameter bukan array");
    expect(params[2]).toBe("mineru4-basic-torch-cuda-v1+visual-ollama-v1");
    const metadata = recordOf(JSON.parse(String(params[6])) as unknown);
    expect(metadata["canonicalMediaType"]).toBe("image/png");
    expect(metadata["parseProfile"]).toBe("knowledge");
  });

  it("rejects image manifest whose canonical media type differs from the input", async () => {
    installFetchMock({
      inputChecksum: IMAGE_CHECKSUM,
      canonicalMediaType: "application/pdf",
    });
    const { worker, query, putObject } = service(
      {},
      { mimeType: "image/png", bytes: IMAGE_BYTES, checksum: IMAGE_CHECKSUM },
    );

    await expect(worker.tick()).resolves.toBe(true);

    expect(putObject).not.toHaveBeenCalled();
    const failed = query.mock.calls.find(([sql]) => sql.includes("fail_knowledge_job"));
    const params = requiredValue(failed?.[1]);
    if (!isUnknownArray(params)) throw new Error("Parameter bukan array");
    expect(parseJson(params[2])).toMatchObject({ code: "FAST_PARSER_INVALID_RESPONSE" });
    expect(params[3]).toBe(false);
  });

  it("marks PDF parser unavailable without credentials and never falls back locally", async () => {
    const fetchMock = installFetchMock();
    const { worker, query, putObject } = service({ LIGHTRAG_SERVICE_TOKEN: "" });

    await expect(worker.tick()).resolves.toBe(true);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
    const failed = query.mock.calls.find(([sql]) => sql.includes("fail_knowledge_job"));
    expect(failed).toBeDefined();
    const params = requiredValue(failed?.[1]);
    if (!isUnknownArray(params)) throw new Error("Parameter bukan array");
    expect(parseJson(params[2])).toMatchObject({ code: "PARSER_UNAVAILABLE" });
    expect(params[3]).toBe(false);
  });

  it("maps quality floor failures to a permanent job failure", async () => {
    installFetchMock({ quality: true });
    const { worker, query, putObject } = service();

    await expect(worker.tick()).resolves.toBe(true);

    expect(putObject).not.toHaveBeenCalled();
    const failed = query.mock.calls.find(([sql]) => sql.includes("fail_knowledge_job"));
    expect(failed).toBeDefined();
    const params = requiredValue(failed?.[1]);
    if (!isUnknownArray(params)) throw new Error("Parameter bukan array");
    expect(parseJson(params[2])).toMatchObject({ code: "QUALITY_FLOOR_NOT_MET" });
    expect(params[3]).toBe(false);
  });
});

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") throw new Error("not string");
  return JSON.parse(value) as unknown;
}
