import "server-only";
import { randomUUID } from "node:crypto";
import { signAdapterRequest } from "@/lib/lightrag/signature";
import { parseJobResponseSchema, parseManifestSchema } from "./parse-contracts";

const MAX_RESPONSE_BYTES = 65_536;
const MAX_MARKDOWN_BYTES = 20_971_520;
const MAX_DERIVATIVE_BYTES = 104_857_600;

async function parseResponse(response: Response): Promise<unknown> {
  if (!response.ok) {
    const text = await response.text().catch(() => "unknown error");
    throw Object.assign(new Error(text), { code: "ADAPTER_ERROR", status: response.status });
  }
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_RESPONSE_BYTES)
    throw Object.assign(new Error("Response too large"), { code: "RESPONSE_TOO_LARGE" });
  return JSON.parse(new TextDecoder().decode(body));
}

async function parseBinary(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.ok) {
    const text = await response.text().catch(() => "unknown error");
    throw Object.assign(new Error(text), { code: "ADAPTER_ERROR", status: response.status });
  }
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.byteLength > limit)
    throw Object.assign(new Error("Artifact too large"), { code: "ARTIFACT_TOO_LARGE" });
  return body;
}

function multipart(metadata: Record<string, unknown>, file: Uint8Array) {
  const boundary = `gemastik-parse-${String(metadata["parseJobKey"])}`;
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="metadata"\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="input"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + file.length + tail.length);
  body.set(head, 0);
  body.set(file, head.length);
  body.set(tail, head.length + file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export class LightRagParseClient {
  constructor(
    private readonly config: {
      baseUrl: string;
      token: string;
      signingSecret: string;
      timeoutMs: number;
    },
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private async request(
    method: string,
    path: string,
    workspaceKey: string,
    body: Uint8Array,
    contentType?: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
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
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)])
        : AbortSignal.timeout(this.config.timeoutMs),
    });
    return response;
  }

  async createParseJob(
    workspaceKey: string,
    metadata: {
      parseJobKey: string;
      filename: string;
      mediaType: string;
      inputChecksum: string;
      parseProfile?: "knowledge" | "chat-fast" | undefined;
    },
    file: Uint8Array,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs`;
    const { body, contentType } = multipart(metadata, file);
    const response = await this.request(
      "POST",
      path,
      workspaceKey,
      body,
      contentType,
      idempotencyKey,
      signal,
    );
    return parseJobResponseSchema.parse(await parseResponse(response));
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
    return parseJobResponseSchema.parse(await parseResponse(response));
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
    return parseManifestSchema.parse(await parseResponse(response));
  }

  async downloadParseArtifact(
    workspaceKey: string,
    parseJobKey: string,
    artifactName: "markdown" | "derivative",
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}/artifacts/${artifactName}`;
    const response = await this.request(
      "GET",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      undefined,
      signal,
    );
    const limit = artifactName === "markdown" ? MAX_MARKDOWN_BYTES : MAX_DERIVATIVE_BYTES;
    return parseBinary(response, limit);
  }

  async deleteParseJob(
    workspaceKey: string,
    parseJobKey: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}`;
    const response = await this.request(
      "DELETE",
      path,
      workspaceKey,
      new Uint8Array(),
      undefined,
      idempotencyKey,
      signal,
    );
    return parseJobResponseSchema.parse(await parseResponse(response));
  }
}

function buildHeaders(input: Record<string, string | undefined>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output;
}
