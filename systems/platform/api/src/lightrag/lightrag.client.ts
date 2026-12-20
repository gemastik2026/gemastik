import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  adapterErrorResponseSchema,
  adapterStreamEventSchema,
  documentMutationResponseSchema,
  documentStatusResponseSchema,
  planRequestSchema,
  planResponseSchema,
  queryRequestSchema,
  readinessSchema,
  rerankRequestSchema,
  rerankResponseSchema,
  retrieveRequestSchema,
  retrieveResponseSchema,
  synthesizeRequestSchema,
  synthesizeResponseSchema,
  type AdapterStreamEvent,
  type DocumentMetadata,
  type PlanRequest,
  type PlanResponse,
  type Readiness,
  type RerankRequest,
  type RerankResponse,
  type RetrieveResponse,
  type SynthesizeRequest,
  type SynthesizeResponse,
} from "./lightrag.contracts";

export type LightRagClientConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs: number;
};

export class LightRagError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly status: number,
  ) {
    super(code);
    this.name = "LightRagError";
  }
}

const encoder = new TextEncoder();
const MAX_JSON_BYTES = 65_536;
export const RETRIEVE_MAX_RESPONSE_BYTES = 196_608;
export const KNOWLEDGE_OPERATION_MAX_RESPONSE_BYTES = 262_144;

export type KnowledgeOperation = "knowledge-plan" | "knowledge-rerank" | "knowledge-synthesize";

export function deriveOperationContextKey(
  signingSecret: string,
  operation: KnowledgeOperation,
): string {
  return createHmac("sha256", Buffer.from(signingSecret, "base64"))
    .update(`gemastik-operation-context:v1:${operation}`)
    .digest("hex");
}

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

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

async function boundedText(
  response: Response,
  signal?: AbortSignal,
  maximum = MAX_JSON_BYTES,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximum) throw new LightRagError("RESPONSE_TOO_LARGE", false, 502);
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export class LightRagClient {
  constructor(
    private readonly config: LightRagClientConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private signedHeaders(input: {
    method: string;
    path: string;
    body: Uint8Array;
    workspaceKey: string;
    idempotencyKey: string;
    correlationId: string;
    operation?: KnowledgeOperation | undefined;
  }): Record<string, string> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomUUID();
    const canonical = [
      input.method.toUpperCase(),
      input.path,
      sha256(input.body),
      timestamp,
      nonce,
      input.correlationId,
      input.workspaceKey,
      input.idempotencyKey,
      "1",
    ].join("\n");
    const secret = Buffer.from(this.config.signingSecret, "base64");
    if (secret.byteLength !== 32) throw new LightRagError("SIGNING_SECRET_INVALID", false, 500);
    const signature = createHmac("sha256", secret).update(canonical).digest("hex");
    return {
      Authorization: `Bearer ${this.config.token}`,
      "X-Gemastik-Timestamp": timestamp,
      "X-Gemastik-Nonce": nonce,
      "X-Gemastik-Correlation-Id": input.correlationId,
      "X-Gemastik-Workspace-Key": input.workspaceKey,
      "X-Gemastik-Signature": `v1=${signature}`,
      ...(input.operation ? { "X-Gemastik-Operation": input.operation } : {}),
      ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
    };
  }

  private async request(input: {
    method: string;
    path: string;
    workspaceKey: string;
    body?: Uint8Array | undefined;
    contentType?: string | undefined;
    idempotencyKey?: string | undefined;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
    operation?: KnowledgeOperation | undefined;
  }): Promise<Response> {
    const body = input.body ?? new Uint8Array();
    const correlationId = input.correlationId ?? randomUUID();
    const headers = this.signedHeaders({
      method: input.method,
      path: input.path,
      body,
      workspaceKey: input.workspaceKey,
      idempotencyKey: input.idempotencyKey ?? "",
      correlationId,
      operation: input.operation,
    });
    const timeout = AbortSignal.timeout(input.timeoutMs ?? this.config.timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(`${this.config.baseUrl}${input.path}`, {
        method: input.method,
        headers: {
          ...headers,
          ...(input.contentType ? { "content-type": input.contentType } : {}),
        },
        body: body.length > 0 ? (body as unknown as BodyInit) : undefined,
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new LightRagError("DEPENDENCY_UNAVAILABLE", true, 503);
    }
    if (!response.ok) {
      const text = await boundedText(response).catch(() => "");
      try {
        const parsed = adapterErrorResponseSchema.parse(JSON.parse(text));
        throw new LightRagError(parsed.code, parsed.retryable, response.status);
      } catch (error) {
        if (error instanceof LightRagError) throw error;
        throw new LightRagError(
          response.status >= 500 ? "DEPENDENCY_UNAVAILABLE" : "INVALID_REQUEST",
          response.status >= 500,
          response.status,
        );
      }
    }
    return response;
  }

  async getReadiness(workspaceKey: string, signal?: AbortSignal): Promise<Readiness> {
    const response = await this.request({
      method: "GET",
      path: "/ready",
      workspaceKey,
      signal,
      timeoutMs: 10_000,
    });
    return readinessSchema.parse(JSON.parse(await boundedText(response, signal)));
  }

  async uploadDocument(input: {
    workspaceKey: string;
    metadata: DocumentMetadata;
    file: Uint8Array;
    idempotencyKey: string;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }) {
    const path = `/v1/workspaces/${input.workspaceKey}/documents`;
    const encoded = multipart(input.metadata, input.file);
    const response = await this.request({
      method: "POST",
      path,
      workspaceKey: input.workspaceKey,
      body: encoded.body,
      contentType: encoded.contentType,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      signal: input.signal,
    });
    return documentMutationResponseSchema.parse(
      JSON.parse(await boundedText(response, input.signal)),
    );
  }

  async getDocument(input: {
    workspaceKey: string;
    documentKey: string;
    signal?: AbortSignal | undefined;
  }) {
    const path = `/v1/workspaces/${input.workspaceKey}/documents/${input.documentKey}`;
    const response = await this.request({
      method: "GET",
      path,
      workspaceKey: input.workspaceKey,
      signal: input.signal,
    });
    return documentStatusResponseSchema.parse(
      JSON.parse(await boundedText(response, input.signal)),
    );
  }

  async deleteDocument(input: {
    workspaceKey: string;
    documentKey: string;
    idempotencyKey: string;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }) {
    const path = `/v1/workspaces/${input.workspaceKey}/documents/${input.documentKey}`;
    const response = await this.request({
      method: "DELETE",
      path,
      workspaceKey: input.workspaceKey,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      signal: input.signal,
    });
    return documentMutationResponseSchema.parse(
      JSON.parse(await boundedText(response, input.signal)),
    );
  }

  async *queryStream(input: {
    workspaceKey: string;
    query: string;
    responseInstructions?: string | undefined;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): AsyncGenerator<AdapterStreamEvent> {
    const path = `/v1/workspaces/${input.workspaceKey}/query/stream`;
    const body = encoder.encode(
      JSON.stringify(
        queryRequestSchema.parse({
          query: input.query,
          ...(input.responseInstructions
            ? { responseInstructions: input.responseInstructions }
            : {}),
        }),
      ),
    );
    const response = await this.request({
      method: "POST",
      path,
      workspaceKey: input.workspaceKey,
      body,
      contentType: "application/json",
      correlationId: input.correlationId,
      signal: input.signal,
    });
    if (!response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
      throw new LightRagError("INVALID_CONTENT_TYPE", false, 502);
    }
    if (!response.body) throw new LightRagError("EMPTY_STREAM", true, 502);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    try {
      for (;;) {
        input.signal?.throwIfAborted();
        const { value = "", done } = await reader.read();
        pending += value;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          if (line.length > 65_536) throw new LightRagError("STREAM_LINE_TOO_LARGE", false, 502);
          yield adapterStreamEventSchema.parse(JSON.parse(line));
        }
        if (done) break;
      }
      if (pending.trim()) yield adapterStreamEventSchema.parse(JSON.parse(pending));
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  async retrieve(input: {
    workspaceKey: string;
    query: string;
    limit?: number | undefined;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<RetrieveResponse> {
    const body = encoder.encode(
      JSON.stringify(
        retrieveRequestSchema.parse({
          query: input.query,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ),
    );
    const response = await this.request({
      method: "POST",
      path: `/v1/workspaces/${input.workspaceKey}/retrieve`,
      workspaceKey: input.workspaceKey,
      body,
      contentType: "application/json",
      correlationId: input.correlationId,
      signal: input.signal,
    });
    return retrieveResponseSchema.parse(
      JSON.parse(await boundedText(response, input.signal, RETRIEVE_MAX_RESPONSE_BYTES)),
    );
  }

  private async operationRequest<T>(input: {
    operation: KnowledgeOperation;
    path: string;
    payload: unknown;
    parser: { parse(value: unknown): T };
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<T> {
    const body = encoder.encode(JSON.stringify(input.payload));
    const workspaceKey = deriveOperationContextKey(this.config.signingSecret, input.operation);
    const response = await this.request({
      method: "POST",
      path: input.path,
      workspaceKey,
      body,
      contentType: "application/json",
      correlationId: input.correlationId,
      signal: input.signal,
      operation: input.operation,
    });
    return input.parser.parse(
      JSON.parse(await boundedText(response, input.signal, KNOWLEDGE_OPERATION_MAX_RESPONSE_BYTES)),
    );
  }

  async plan(input: {
    request: PlanRequest;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<PlanResponse> {
    return this.operationRequest({
      operation: "knowledge-plan",
      path: "/v1/knowledge/plan",
      payload: planRequestSchema.parse(input.request),
      parser: planResponseSchema,
      correlationId: input.correlationId,
      signal: input.signal,
    });
  }

  async rerank(input: {
    request: RerankRequest;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<RerankResponse> {
    return this.operationRequest({
      operation: "knowledge-rerank",
      path: "/v1/knowledge/rerank",
      payload: rerankRequestSchema.parse(input.request),
      parser: rerankResponseSchema,
      correlationId: input.correlationId,
      signal: input.signal,
    });
  }

  async synthesize(input: {
    request: SynthesizeRequest;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<SynthesizeResponse> {
    return this.operationRequest({
      operation: "knowledge-synthesize",
      path: "/v1/knowledge/synthesize",
      payload: synthesizeRequestSchema.parse(input.request),
      parser: synthesizeResponseSchema,
      correlationId: input.correlationId,
      signal: input.signal,
    });
  }
}
