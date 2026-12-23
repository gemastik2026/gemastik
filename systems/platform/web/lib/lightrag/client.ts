import "server-only";
import { randomUUID } from "node:crypto";
import {
  adapterErrorResponseSchema,
  adapterStreamEventSchema,
  documentMutationResponseSchema,
  documentStatusResponseSchema,
  queryRequestSchema,
  readinessSchema,
  parseJobMetadataSchema,
  parseJobResponseSchema,
  parseManifestSchema,
  type DocumentMetadata,
  type AdapterStreamEvent,
  type ParseJobMetadata,
} from "./contracts";
import { signAdapterRequest } from "./signature";

type ClientConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs: number;
};

const encoder = new TextEncoder();

function multipart(metadata: DocumentMetadata, file: Uint8Array) {
  const boundary = `gemastik-${metadata.documentKey}`;
  const head = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="metadata"\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${metadata.documentKey}"\r\n` +
      `Content-Type: ${metadata.mediaType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.length + tail.length);
  body.set(head, 0);
  body.set(file, head.length);
  body.set(tail, head.length + file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function parseMultipart(metadata: ParseJobMetadata, file: Uint8Array) {
  const boundary = `gemastik-parse-${randomUUID()}`;
  const head = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="metadata"\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${metadata.filename}"\r\n` +
      `Content-Type: ${metadata.mediaType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.length + tail.length);
  body.set(head, 0);
  body.set(file, head.length);
  body.set(tail, head.length + file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export class LightRagClient {
  constructor(
    private readonly config: ClientConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async request(
    method: string,
    path: string,
    workspaceKey: string,
    body: Uint8Array,
    contentType?: string,
    idempotencyKey?: string,
    externalSignal?: AbortSignal,
  ) {
    const correlationId = randomUUID();
    const headers = signAdapterRequest({
      method,
      path,
      workspaceKey,
      body,
      correlationId,
      nonce: randomUUID(),
      timestamp: Math.floor(Date.now() / 1000).toString(),
      idempotencyKey: idempotencyKey ?? "",
      serviceToken: this.config.token,
      signingSecret: this.config.signingSecret,
    });
    const response = await this.fetcher(`${this.config.baseUrl}${path}`, {
      method,
      headers: buildHeaders({
        ...headers,
        ...(contentType ? { "content-type": contentType } : {}),
      }),

      body: body.length ? new Uint8Array(body) : null,
      signal: externalSignal
        ? AbortSignal.any([externalSignal, AbortSignal.timeout(this.config.timeoutMs)])
        : AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw await adapterError(response);
    return response;
  }

  async uploadDocument(
    workspaceKey: string,
    metadata: DocumentMetadata,
    file: Uint8Array,
    idempotencyKey = randomUUID(),
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/documents`;
    const encoded = multipart(metadata, file);
    const response = await this.request(
      "POST",
      path,
      workspaceKey,
      encoded.body,
      encoded.contentType,
      idempotencyKey,
      signal,
    );
    return documentMutationResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async createParseJob(
    workspaceKey: string,
    metadata: ParseJobMetadata,
    file: Uint8Array,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs`;
    const parsedMetadata = parseJobMetadataSchema.parse(metadata);
    const encoded = parseMultipart(parsedMetadata, file);
    const response = await this.request(
      "POST",
      path,
      workspaceKey,
      encoded.body,
      encoded.contentType,
      idempotencyKey,
      signal,
    );
    return parseJobResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async getParseJob(workspaceKey: string, parseJobKey: string, signal?: AbortSignal) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}`;
    const response = await this.request(
      "GET",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    return parseJobResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async getParseManifest(workspaceKey: string, parseJobKey: string, signal?: AbortSignal) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}/manifest`;
    const response = await this.request(
      "GET",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    return parseManifestSchema.parse(JSON.parse(await readBoundedText(response, 65_536, signal)));
  }

  async downloadParseMarkdown(
    workspaceKey: string,
    parseJobKey: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}/artifacts/markdown`;
    const response = await this.request(
      "GET",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    return readBoundedBytes(response, 2 * 1024 * 1024, signal);
  }

  async getDocument(workspaceKey: string, documentKey: string, signal?: AbortSignal) {
    const path = `/v1/workspaces/${workspaceKey}/documents/${documentKey}`;
    const response = await this.request(
      "GET",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    return documentStatusResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async deleteDocument(
    workspaceKey: string,
    documentKey: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/documents/${documentKey}`;
    const response = await this.request(
      "DELETE",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      idempotencyKey,
      signal,
    );
    return documentMutationResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async getReadiness(workspaceKey: string, signal?: AbortSignal) {
    const response = await this.request(
      "GET",
      "/ready",
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    return readinessSchema.parse(JSON.parse(await readBoundedText(response, 65_536, signal)));
  }

  async downloadDerivative(
    workspaceKey: string,
    documentKey: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const path = `/v1/workspaces/${workspaceKey}/documents/${documentKey}/derivative`;
    return this.request("GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal);
  }

  async *queryStream(
    workspaceKey: string,
    query: string,
    signal?: AbortSignal,
    responseInstructions?: string,
  ): AsyncGenerator<AdapterStreamEvent> {
    const path = `/v1/workspaces/${workspaceKey}/query/stream`;
    const body = encoder.encode(
      JSON.stringify(
        queryRequestSchema.parse({
          query,
          ...(responseInstructions ? { responseInstructions } : {}),
        }),
      ),
    );
    const response = await this.request(
      "POST",
      path,
      workspaceKey,
      body,
      "application/json",
      undefined,
      signal,
    );
    if (!response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
      throw Object.assign(new Error("INVALID_CONTENT_TYPE"), {
        code: "INVALID_CONTENT_TYPE",
      });
    }
    if (!response.body) throw new Error("EMPTY_STREAM");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    let phase: "references" | "tokens" | "done" = "references";
    let completed = false;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const { value = "", done } = await reader.read();
        pending += value;
        if (pending.length > 65_536 && !pending.includes("\n")) {
          throw new Error("STREAM_LINE_TOO_LARGE");
        }
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          if (line.length > 65_536) throw new Error("STREAM_LINE_TOO_LARGE");
          const event = adapterStreamEventSchema.parse(JSON.parse(line));
          if (event.type === "references") {
            if (phase !== "references") throw new Error("INVALID_STREAM_ORDER");
            phase = "tokens";
          } else if (event.type === "done" || event.type === "error") {
            if (phase !== "tokens") throw new Error("INVALID_STREAM_ORDER");
            phase = "done";
          } else if (phase !== "tokens") {
            throw new Error("INVALID_STREAM_ORDER");
          }
          yield event;
        }
        if (done) break;
      }
      if (pending || phase !== "done") throw new Error("TRUNCATED_STREAM");
      completed = true;
    } finally {
      if (!completed) await reader.cancel().catch(() => undefined);
    }
  }
}

async function readBoundedText(response: Response, maximum: number, signal?: AbortSignal) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    signal?.throwIfAborted();
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new Error("ADAPTER_ERROR_BODY_TOO_LARGE");
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function readBoundedBytes(response: Response, maximum: number, signal?: AbortSignal) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { done, value } = await reader.read();
    if (done) {
      const result = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return result;
    }
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new Error("PARSE_MARKDOWN_TOO_LARGE");
    }
    chunks.push(value);
  }
}

class AdapterClientError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfter: number;
  readonly correlationId: string | undefined;

  constructor(code: string, retryable: boolean, retryAfter: number, correlationId?: string) {
    super(code);
    this.name = "AdapterClientError";
    this.code = code;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
    this.correlationId = correlationId;
  }
}

async function adapterError(response: Response) {
  const parsedRetryAfter = Number.parseInt(response.headers.get("retry-after") ?? "0", 10);
  const retryAfter = Number.isFinite(parsedRetryAfter)
    ? Math.min(60, Math.max(0, parsedRetryAfter))
    : 0;
  let parsed: ReturnType<typeof adapterErrorResponseSchema.parse>;
  try {
    const body = await readBoundedText(response, 65_536);
    parsed = adapterErrorResponseSchema.parse(JSON.parse(body));
  } catch {
    return new AdapterClientError(
      "ADAPTER_REQUEST_FAILED",
      response.status === 429 || response.status === 503,
      retryAfter,
    );
  }
  return new AdapterClientError(parsed.code, parsed.retryable, retryAfter, parsed.correlationId);
}

function buildHeaders(input: Record<string, string | undefined>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output;
}
