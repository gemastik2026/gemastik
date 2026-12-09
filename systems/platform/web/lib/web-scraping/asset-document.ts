import { createHash } from "node:crypto";
import { InputFailure } from "@/lib/knowledge/retry";
import type { LightRagParseClient } from "@/lib/knowledge/parse-client";
import type { FirecrawlDocument } from "@/lib/firecrawl/contracts";
import {
  fetchOriginalAsset,
  MAX_PUBLIC_DOCUMENT_BYTES,
  SUPPORTED_PUBLIC_DOCUMENT_MEDIA_TYPES,
} from "./assets";
import type { AcquiredAsset, FetchAssetInput } from "./assets";

const PARSE_POLL_MS = 2_000;

type ParseClientPort = Pick<
  LightRagParseClient,
  "createParseJob" | "getParseJob" | "getParseManifest" | "downloadParseArtifact" | "deleteParseJob"
>;

export type AssetDocumentInput = {
  url: string;
  allowedHosts: readonly string[];
  workspaceKey: string;
  /** Stable for one scrape attempt, but different when the job is retried. */
  idempotencyScope?: string;
  signal: AbortSignal;
};

export type AssetDocumentDependencies = {
  fetchAsset?: (input: FetchAssetInput) => Promise<AcquiredAsset>;
  parseClient?: ParseClientPort;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function adapterIdempotencyKey(
  parseJobKey: string,
  operation: "create" | "delete",
  idempotencyScope: string,
): string {
  const bytes = createHash("sha256")
    .update(`ppid-parse-adapter-idempotency:v2:${idempotencyScope}:${operation}:${parseJobKey}`)
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Asset parse aborted");
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function extensionFor(mediaType: AcquiredAsset["mediaType"]): string {
  switch (mediaType) {
    case "application/pdf":
      return "pdf";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return "docx";
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      return "xlsx";
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      return "pptx";
    case "text/html":
      return "html";
    case "text/markdown":
    case "text/x-markdown":
      return "md";
    case "text/plain":
      return "txt";
    default:
      return "bin";
  }
}

function filenameFor(asset: AcquiredAsset): string {
  let segment = "document";
  try {
    const pathname = new URL(asset.finalUrl).pathname;
    const segments = pathname.split("/").filter(Boolean);
    const downloadIndex = segments.findIndex((value) => value.toLowerCase() === "download");
    segment = segments.at(Math.max(0, downloadIndex - 1)) ?? segments.at(-1) ?? segment;
    segment = decodeURIComponent(segment);
  } catch {
    // The URL has already passed public URL validation; keep a safe fallback if
    // a malformed path is returned by a dependency.
  }
  const sanitized = segment.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "") || "document";
  const extension = extensionFor(asset.mediaType);
  const withExtension = sanitized.includes(".") ? sanitized : `${sanitized}.${extension}`;
  return withExtension.slice(0, 180);
}

function titleFor(filename: string): string {
  return filename.replace(/\.[^.]+$/, "") || filename;
}

function textDocument(asset: AcquiredAsset, filename: string): FirecrawlDocument {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(asset.bytes);
  const isHtml = asset.mediaType === "text/html";
  return {
    sourceUrl: asset.sourceUrl,
    finalUrl: asset.finalUrl,
    title: titleFor(filename),
    publicationDate: asset.publicationDate,
    markdown: isHtml ? "" : text,
    html: isHtml ? text : null,
    rawHtml: null,
    links: [],
    images: [],
    screenshot: null,
    attributes: [],
    metadata: {
      title: titleFor(filename),
      contentType: asset.mediaType,
      url: asset.finalUrl,
      ...(asset.publicationDate ? { modifiedTime: asset.publicationDate } : {}),
    },
  };
}

function parserFailure(parseJob: { failure: { code: string; retryable: boolean } | null }): Error {
  const code = parseJob.failure?.code ?? "PROCESSING_FAILED";
  return Object.assign(new Error(code), {
    code,
    retryable: parseJob.failure?.retryable ?? true,
  });
}

async function parseBinaryAsset(
  asset: AcquiredAsset,
  input: AssetDocumentInput,
  parseClient: ParseClientPort,
  waitFor: (milliseconds: number, signal: AbortSignal) => Promise<void>,
): Promise<FirecrawlDocument> {
  const filename = filenameFor(asset);
  const parseJobKey = sha256(
    `ppid-crawl-parse:v1:${input.workspaceKey}:${asset.finalUrl}:${asset.rawChecksum}`,
  );
  const idempotencyScope = input.idempotencyScope ?? "default";
  const createIdempotencyKey = adapterIdempotencyKey(parseJobKey, "create", idempotencyScope);
  const deleteIdempotencyKey = adapterIdempotencyKey(parseJobKey, "delete", idempotencyScope);
  let created = false;
  try {
    const initial = await parseClient.createParseJob(
      input.workspaceKey,
      {
        parseJobKey,
        filename,
        mediaType: asset.mediaType,
        inputChecksum: asset.rawChecksum,
        parseProfile: "knowledge",
      },
      asset.bytes,
      createIdempotencyKey,
      input.signal,
    );
    created = true;
    let parseJob = initial;
    while (parseJob.status === "queued" || parseJob.status === "parsing") {
      await waitFor(PARSE_POLL_MS, input.signal);
      parseJob = await parseClient.getParseJob(input.workspaceKey, parseJobKey, input.signal);
    }
    if (parseJob.status === "failed") throw parserFailure(parseJob);
    if (parseJob.status !== "completed") {
      throw Object.assign(new Error("PROCESSING_FAILED"), {
        code: "PROCESSING_FAILED",
        retryable: true,
      });
    }

    const manifest = await parseClient.getParseManifest(
      input.workspaceKey,
      parseJobKey,
      input.signal,
    );
    if (manifest.inputChecksum !== asset.rawChecksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum input parser tidak sesuai.");
    }
    const markdownBytes = await parseClient.downloadParseArtifact(
      input.workspaceKey,
      parseJobKey,
      "markdown",
      input.signal,
    );
    if (sha256(markdownBytes) !== manifest.markdownChecksum) {
      throw new InputFailure(
        "APPROVED_MARKDOWN_CHECKSUM_MISMATCH",
        "Checksum Markdown parser tidak sesuai.",
      );
    }
    const markdown = new TextDecoder("utf-8", { fatal: true }).decode(markdownBytes);
    return {
      sourceUrl: asset.sourceUrl,
      finalUrl: asset.finalUrl,
      title: titleFor(filename),
      publicationDate: asset.publicationDate,
      markdown,
      html: null,
      rawHtml: null,
      links: [],
      images: [],
      screenshot: null,
      attributes: [],
      metadata: {
        title: titleFor(filename),
        contentType: asset.mediaType,
        url: asset.finalUrl,
        parser: "lightrag",
        ...(asset.publicationDate ? { modifiedTime: asset.publicationDate } : {}),
      },
    };
  } finally {
    if (created) {
      await parseClient
        .deleteParseJob(
          input.workspaceKey,
          parseJobKey,
          deleteIdempotencyKey,
          new AbortController().signal,
        )
        .catch(() => undefined);
    }
  }
}

export async function acquireAssetDocument(
  input: AssetDocumentInput,
  dependencies: AssetDocumentDependencies,
): Promise<FirecrawlDocument> {
  const fetchAsset =
    dependencies.fetchAsset ?? ((request: FetchAssetInput) => fetchOriginalAsset(request));
  const asset = await fetchAsset({
    url: input.url,
    policy: {
      allowedDomains: [...input.allowedHosts],
      includePaths: [],
      excludePaths: [],
    },
    maxBytes: MAX_PUBLIC_DOCUMENT_BYTES,
    enabledTypes: [...SUPPORTED_PUBLIC_DOCUMENT_MEDIA_TYPES],
  });
  const filename = filenameFor(asset);
  if (asset.mediaType.startsWith("text/")) return textDocument(asset, filename);
  if (!dependencies.parseClient) {
    throw new InputFailure("PARSER_UNAVAILABLE", "Parser dokumen tidak tersedia.");
  }
  return parseBinaryAsset(asset, input, dependencies.parseClient, dependencies.wait ?? wait);
}
