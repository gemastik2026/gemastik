import "server-only";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  commandResponseSchema,
  createEvaluationRequestSchema,
  evaluationEventSchema,
  evaluationCommandSchema,
  inputAcceptedSchema,
  sessionCreatedSchema,
  type CreateEvaluationRequest,
  type EvaluationCommand,
  type CommandResponse,
  type EvaluationEvent,
  type SessionCreated,
  type InputAccepted,
} from "./contracts";

type ClientConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs: number;
};

const encoder = new TextEncoder();

type SignInput = {
  method: string;
  path: string;
  body: Uint8Array;
  timestamp: string;
  nonce: string;
  correlationId: string;
  workspaceKey: string;
  idempotencyKey: string;
  signingSecret: string;
  serviceToken: string;
};

function signRequest(input: SignInput): Record<string, string> {
  const canonical = [
    input.method.toUpperCase(),
    input.path,
    createHash("sha256").update(input.body).digest("hex"),
    input.timestamp,
    input.nonce,
    input.correlationId,
    input.workspaceKey,
    input.idempotencyKey,
    "1",
  ].join("\n");
  const secret = Buffer.from(input.signingSecret, "base64");
  const signature = createHmac("sha256", secret).update(canonical).digest("hex");
  return {
    Authorization: `Bearer ${input.serviceToken}`,
    "X-Gemastik-Timestamp": input.timestamp,
    "X-Gemastik-Nonce": input.nonce,
    "X-Gemastik-Correlation-Id": input.correlationId,
    "X-Gemastik-Workspace-Key": input.workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
    ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
  };
}

async function readBoundedText(response: Response, maximum: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new Error("EVALUATOR_ERROR_BODY_TOO_LARGE");
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function evaluatorError(response: Response) {
  let parsed;
  try {
    const body = await readBoundedText(response, 65_536);
    parsed = JSON.parse(body);
  } catch {
    return Object.assign(new Error("EVALUATOR_REQUEST_FAILED"), {
      code: "EVALUATOR_REQUEST_FAILED",
    });
  }
  return Object.assign(new Error(parsed.code), {
    code: parsed.code,
    correlationId: parsed.correlationId,
  });
}

export class SkillEvaluatorClient {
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
    extraUnsignedHeaders?: Record<string, string>,
  ) {
    const correlationId = randomUUID();
    const nonce = randomUUID();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const headers = signRequest({
      method,
      path,
      workspaceKey,
      body,
      correlationId,
      nonce,
      timestamp,
      idempotencyKey: idempotencyKey ?? "",
      serviceToken: this.config.token,
      signingSecret: this.config.signingSecret,
    });
    const response = await this.fetcher(`${this.config.baseUrl}${path}`, {
      method,
      headers: {
        ...headers,
        ...extraUnsignedHeaders,
        ...(contentType ? { "content-type": contentType } : {}),
      },
      body: body.length ? (body as BodyInit) : undefined,
      signal: externalSignal
        ? AbortSignal.any([externalSignal, AbortSignal.timeout(this.config.timeoutMs)])
        : AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw await evaluatorError(response);
    return response;
  }

  async eventsRaw(
    workspaceKey: string,
    sessionId: string,
    lastEventId?: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/events`;
    const extraUnsignedHeaders = lastEventId ? { "last-event-id": lastEventId } : undefined;
    return this.request(
      "GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal, extraUnsignedHeaders,
    );
  }

  async create(
    workspaceKey: string,
    req: CreateEvaluationRequest,
    signal?: AbortSignal,
  ): Promise<SessionCreated> {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations`;
    const body = encoder.encode(
      JSON.stringify(createEvaluationRequestSchema.parse(req)),
    );
    const response = await this.request(
      "POST", path, workspaceKey, body, "application/json", undefined, signal,
    );
    return sessionCreatedSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async uploadInput(
    workspaceKey: string,
    sessionId: string,
    filename: string,
    file: Uint8Array,
    signal?: AbortSignal,
  ): Promise<InputAccepted> {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/inputs`;
    const boundary = `gemastik-${randomUUID()}`;
    const head = encoder.encode(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.length + file.length + tail.length);
    body.set(head, 0);
    body.set(file, head.length);
    body.set(tail, head.length + file.length);
    const response = await this.request(
      "POST",
      path,
      workspaceKey,
      body,
      `multipart/form-data; boundary=${boundary}`,
      undefined,
      signal,
    );
    return inputAcceptedSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async command(
    workspaceKey: string,
    sessionId: string,
    cmd: EvaluationCommand,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<CommandResponse> {
    idempotencyKey = idempotencyKey || randomUUID();
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/commands`;
    const body = encoder.encode(
      JSON.stringify(evaluationCommandSchema.parse(cmd)),
    );
    const response = await this.request(
      "POST", path, workspaceKey, body, "application/json", idempotencyKey, signal,
    );
    return commandResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536)),
    );
  }

  async *events(
    workspaceKey: string,
    sessionId: string,
    signal?: AbortSignal,
  ): AsyncGenerator<EvaluationEvent> {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/events`;
    const response = await this.request(
      "GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    if (!response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
      throw Object.assign(new Error("INVALID_CONTENT_TYPE"), { code: "INVALID_CONTENT_TYPE" });
    }
    if (!response.body) throw new Error("EMPTY_STREAM");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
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
          yield evaluationEventSchema.parse(JSON.parse(line));
        }
        if (done) break;
      }
      if (pending) throw new Error("TRUNCATED_STREAM");
      completed = true;
    } finally {
      if (!completed) await reader.cancel().catch(() => undefined);
    }
  }

  async confirm(
    workspaceKey: string,
    sessionId: string,
    confirmationId: string,
    accepted: boolean,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/confirmations/${confirmationId}`;
    const body = encoder.encode(JSON.stringify({ accepted }));
    const response = await this.request(
      "POST", path, workspaceKey, body, "application/json", undefined, signal,
    );
    return response.status;
  }

  async delete(
    workspaceKey: string,
    sessionId: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}`;
    const response = await this.request(
      "DELETE", path, workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    return response.status;
  }
}
