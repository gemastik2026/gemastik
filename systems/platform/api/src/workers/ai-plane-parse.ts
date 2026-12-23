import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { deriveKnowledgeParseWorkspaceKey as deriveKnowledgeParseWorkspaceKeyFromKeys } from "../lightrag/lightrag.keys";

export function deriveKnowledgeParseWorkspaceKey(input: {
  secret: string;
  knowledgeSpaceId: string;
}): string {
  try {
    signingKey(input.secret);
    return deriveKnowledgeParseWorkspaceKeyFromKeys(input);
  } catch {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
}

export type ParseProfile = "knowledge" | "chat-fast";

export type AiPlaneParseConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs?: number | undefined;
  requestTimeoutMs?: number | undefined;
  pollIntervalsMs?: readonly number[] | undefined;
};

export type ParseStatistics = {
  textLength: number;
  headingCount: number;
  tableCount: number;
  formulaCount: number;
  visualDescriptionCount: number;
};

export type ParseManifest = {
  apiVersion: "1";
  parseJobKey: string;
  parserVersion: string;
  pipelineVersion: string;
  inputChecksum: string;
  markdownChecksum: string;
  canonicalMediaType: string;
  sectionCount: number;
  statistics: ParseStatistics;
  artifacts: { markdown: "markdown"; derivative: "derivative" | null };
  warnings: string[];
  expiresAt: string;
};

export type AiPlaneParseResult =
  | { status: "completed"; markdown: string; manifest: ParseManifest }
  | { status: "quality_floor_not_met"; markdown: null };

const opaqueKeySchema = z.string().regex(/^[a-f0-9]{64}$/);
const canonicalMediaTypeSchema = z.enum([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const parseFailureSchema = z
  .object({
    code: z.string().min(1).max(100),
    retryable: z.boolean(),
  })
  .strict();
const statusResponseSchema = z
  .object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    status: z.enum(["queued", "parsing", "completed", "failed", "deleted"]),
    replayed: z.boolean(),
    failure: parseFailureSchema.nullable(),
  })
  .strict();
const parseStatisticsSchema = z
  .object({
    textLength: z.number().int().nonnegative(),
    headingCount: z.number().int().nonnegative(),
    tableCount: z.number().int().nonnegative(),
    formulaCount: z.number().int().nonnegative(),
    visualDescriptionCount: z.number().int().nonnegative(),
  })
  .strict();
const manifestSchema = z
  .object({
    apiVersion: z.literal("1"),
    parseJobKey: opaqueKeySchema,
    parserVersion: z.string().min(1).max(100),
    pipelineVersion: opaqueKeySchema,
    inputChecksum: opaqueKeySchema,
    markdownChecksum: opaqueKeySchema,
    canonicalMediaType: canonicalMediaTypeSchema,
    sectionCount: z.number().int().nonnegative(),
    statistics: parseStatisticsSchema,
    artifacts: z
      .object({
        markdown: z.literal("markdown"),
        derivative: z.literal("derivative").nullable(),
      })
      .strict(),
    warnings: z.array(z.string().min(1).max(300)).max(50),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
const errorResponseSchema = z
  .object({
    code: z.string().min(1).max(100).optional(),
    retryable: z.boolean().optional(),
  })
  .passthrough();

const MAX_JSON_BYTES = 256 * 1024;
const MAX_MARKDOWN_BYTES = 16 * 1024 * 1024;
const MAX_ATTEMPTS_CREATE = 2;
const DEFAULT_POLL_INTERVALS_MS = [250, 500, 1000] as const;
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export class AiPlaneParseError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(code);
    this.name = "AiPlaneParseError";
  }
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableUuid(seed: string): string {
  const hex = sha256Hex(seed).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ((Number.parseInt(required(hex[16]), 16) & 0x3) | 0x8).toString(16);
  const text = hex.join("");
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(
    16,
    20,
  )}-${text.slice(20)}`;
}

function signingKey(secret: string): Buffer {
  const key = Buffer.from(secret, "base64");
  if (key.byteLength !== 32) {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
  return key;
}

export function deriveChatParseWorkspaceKey(conversationId: string): string {
  return sha256Hex(`chat-attachments:${conversationId}`);
}

export function sanitizeParseFilename(filename: string, mediaType: string): string {
  const cleaned = filename
    .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    const extension =
      mediaType === "application/pdf"
        ? ".pdf"
        : mediaType === "image/png"
          ? ".png"
          : mediaType === "image/jpeg"
            ? ".jpg"
            : mediaType === "image/webp"
              ? ".webp"
              : mediaType === "text/plain"
                ? ".txt"
                : mediaType === "text/markdown" || mediaType === "text/x-markdown"
                  ? ".md"
                  : mediaType === "text/html"
                    ? ".html"
                    : "";
    return `document${extension}`;
  }
  return cleaned;
}

function signHeaders(input: {
  method: string;
  path: string;
  body: Uint8Array;
  workspaceKey: string;
  idempotencyKey: string;
  correlationId: string;
  token: string;
  signingSecret: string;
}): Record<string, string> {
  const secret = signingKey(input.signingSecret);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomUUID();
  const canonical = [
    input.method.toUpperCase(),
    input.path,
    sha256Hex(input.body),
    timestamp,
    nonce,
    input.correlationId,
    input.workspaceKey,
    input.idempotencyKey,
    "1",
  ].join("\n");
  const signature = createHmac("sha256", secret).update(canonical).digest("hex");
  return {
    Authorization: `Bearer ${input.token}`,
    "X-Gemastik-Timestamp": timestamp,
    "X-Gemastik-Nonce": nonce,
    "X-Gemastik-Correlation-Id": input.correlationId,
    "X-Gemastik-Workspace-Key": input.workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
    ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
  };
}

function buildMultipart(
  metadata: {
    parseJobKey: string;
    filename: string;
    mediaType: string;
    inputChecksum: string;
    parseProfile: ParseProfile;
  },
  file: Uint8Array,
): { body: Uint8Array; contentType: string } {
  const boundary = `gemastik-parse-${metadata.parseJobKey.slice(0, 24)}-${randomUUID()}`;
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

async function readBoundedBytes(
  response: Response,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw new Error("PARSE_ABORTED");
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const value = Number.parseInt(declared, 10);
    if (!Number.isFinite(value) || value < 0 || value > limit) {
      await response.body?.cancel().catch(() => undefined);
      throw new AiPlaneParseError("FAST_PARSER_RESPONSE_TOO_LARGE", false);
    }
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new Error("PARSE_ABORTED");
      }
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new AiPlaneParseError("FAST_PARSER_RESPONSE_TOO_LARGE", false);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (
      error instanceof AiPlaneParseError ||
      (error instanceof Error && error.message === "PARSE_ABORTED")
    ) {
      throw error;
    }
    if (signal?.aborted) throw new Error("PARSE_ABORTED");
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", true);
  } finally {
    reader.releaseLock();
  }
  if (signal?.aborted) throw new Error("PARSE_ABORTED");
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function readJsonBounded(
  response: Response,
  limit: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const bytes = await readBoundedBytes(response, limit, signal);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("ABORTED"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("ABORTED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

type OperationContext = {
  config: AiPlaneParseConfig;
  workspaceKey: string;
  deadline: number;
  signal?: AbortSignal | undefined;
  parseJobKey: string;
  correlationId: string;
};

async function signedFetch(
  context: OperationContext,
  method: string,
  path: string,
  body: Uint8Array,
  options?: {
    contentType?: string | undefined;
    idempotencyKey?: string | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<Response> {
  const remaining = context.deadline - Date.now();
  if (remaining <= 0) throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
  const headers = signHeaders({
    method,
    path,
    body,
    workspaceKey: context.workspaceKey,
    idempotencyKey: options?.idempotencyKey ?? "",
    correlationId: context.correlationId,
    token: context.config.token,
    signingSecret: context.config.signingSecret,
  });
  const timeout = AbortSignal.timeout(
    Math.max(1, Math.min(context.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, remaining)),
  );
  const signals: AbortSignal[] = [timeout];
  if (context.signal) signals.push(context.signal);
  if (options?.signal) signals.push(options.signal);
  const signal = signals.length === 1 ? timeout : AbortSignal.any(signals);
  try {
    return await fetch(`${context.config.baseUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        ...headers,
        ...(options?.contentType ? { "content-type": options.contentType } : {}),
      },
      body: body.length > 0 ? Buffer.from(body) : null,
      signal,
    });
  } catch {
    if (context.signal?.aborted) throw new Error("PARSE_ABORTED");
    if (Date.now() >= context.deadline || timeout.aborted) {
      throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
    }
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", true);
  }
}

async function errorFromResponse(response: Response): Promise<AiPlaneParseError> {
  try {
    const body = await readBoundedBytes(response, MAX_JSON_BYTES);
    const parsed = errorResponseSchema.parse(JSON.parse(new TextDecoder().decode(body)) as unknown);
    const code =
      parsed.code ?? (response.status >= 500 ? "PARSER_UNAVAILABLE" : "PROCESSING_FAILED");
    return new AiPlaneParseError(
      code,
      parsed.retryable ?? (response.status >= 500 || response.status === 429),
    );
  } catch {
    return new AiPlaneParseError(
      response.status >= 500 || response.status === 429
        ? "PARSER_UNAVAILABLE"
        : "PROCESSING_FAILED",
      response.status >= 500 || response.status === 429,
    );
  }
}

function parseStatus(payload: unknown, parseJobKey: string): z.infer<typeof statusResponseSchema> {
  const result = statusResponseSchema.safeParse(payload);
  if (!result.success || result.data.parseJobKey !== parseJobKey) {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
  return result.data;
}

function responseForTerminalStatus(
  status: z.infer<typeof statusResponseSchema>,
): "completed" | { status: "quality_floor_not_met"; markdown: null } {
  if (status.status === "completed") return "completed";
  if (status.status === "failed") {
    const code = status.failure?.code ?? "PROCESSING_FAILED";
    if (code === "QUALITY_FLOOR_NOT_MET") {
      return { status: "quality_floor_not_met", markdown: null };
    }
    throw new AiPlaneParseError(code, Boolean(status.failure?.retryable));
  }
  if (status.status === "deleted") {
    throw new AiPlaneParseError("PROCESSING_FAILED", false);
  }
  throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
}

async function createTask(
  context: OperationContext,
  body: Uint8Array,
  contentType: string,
  createPath: string,
  createIdempotencyKey: string,
): Promise<z.infer<typeof statusResponseSchema>> {
  let lastError: AiPlaneParseError | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS_CREATE; attempt += 1) {
    let response: Response;
    try {
      response = await signedFetch(context, "POST", createPath, body, {
        contentType,
        idempotencyKey: createIdempotencyKey,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "PARSE_ABORTED") throw error;
      lastError =
        error instanceof AiPlaneParseError
          ? error
          : new AiPlaneParseError("PARSER_UNAVAILABLE", true);
      if (!lastError.retryable || attempt + 1 >= MAX_ATTEMPTS_CREATE) throw lastError;
      await sleep(100, context.signal);
      continue;
    }
    if (response.status === 202 || response.status === 200) {
      const payload = await readJsonBounded(response, MAX_JSON_BYTES, context.signal);
      return parseStatus(payload, context.parseJobKey);
    }
    lastError = await errorFromResponse(response);
    if (!lastError.retryable || response.status < 500 || attempt + 1 >= MAX_ATTEMPTS_CREATE) {
      throw lastError;
    }
    await sleep(100, context.signal);
  }
  throw lastError ?? new AiPlaneParseError("PARSER_UNAVAILABLE", true);
}

async function waitForCompletion(
  context: OperationContext,
  initial: z.infer<typeof statusResponseSchema>,
  jobPath: string,
  pollIntervals: readonly number[],
): Promise<"completed" | { status: "quality_floor_not_met"; markdown: null }> {
  if (initial.status === "completed") return "completed";
  if (initial.status === "failed" || initial.status === "deleted") {
    return responseForTerminalStatus(initial);
  }
  let attempt = 0;
  for (;;) {
    const delay = pollIntervals[Math.min(attempt, pollIntervals.length - 1)] ?? 1000;
    attempt += 1;
    const remaining = context.deadline - Date.now();
    if (remaining <= 0) throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
    let response: Response;
    try {
      await sleep(Math.min(delay, remaining), context.signal);
      response = await signedFetch(context, "GET", jobPath, new Uint8Array());
    } catch (error) {
      if (context.signal?.aborted) throw new Error("PARSE_ABORTED");
      if (error instanceof Error && error.message === "PARSE_ABORTED") throw error;
      if (Date.now() >= context.deadline) {
        throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
      }
      if (error instanceof AiPlaneParseError && !error.retryable) throw error;
      continue;
    }
    if (!response.ok) {
      const error = await errorFromResponse(response);
      if (!error.retryable || Date.now() >= context.deadline) {
        throw Date.now() >= context.deadline && error.retryable
          ? new AiPlaneParseError("PROCESSING_TIMEOUT", true)
          : error;
      }
      continue;
    }
    let payload: unknown;
    try {
      payload = await readJsonBounded(response, MAX_JSON_BYTES, context.signal);
    } catch (error) {
      if (context.signal?.aborted) throw new Error("PARSE_ABORTED");
      if (error instanceof Error && error.message === "PARSE_ABORTED") throw error;
      if (Date.now() >= context.deadline) {
        throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
      }
      if (error instanceof AiPlaneParseError && !error.retryable) throw error;
      continue;
    }
    const status = parseStatus(payload, context.parseJobKey);
    if (status.status === "completed") return "completed";
    if (status.status === "failed" || status.status === "deleted") {
      return responseForTerminalStatus(status);
    }
  }
}

function validateManifest(
  payload: unknown,
  input: {
    parseJobKey: string;
    inputChecksum: string;
    mediaType: string;
    expectedPipelineVersion?: string | undefined;
  },
): ParseManifest {
  const parsed = manifestSchema.safeParse(payload);
  if (!parsed.success) throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  const manifest = parsed.data;
  if (
    manifest.parseJobKey !== input.parseJobKey ||
    manifest.inputChecksum !== input.inputChecksum ||
    manifest.artifacts.markdown !== "markdown"
  ) {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
  if (
    input.expectedPipelineVersion !== undefined &&
    manifest.pipelineVersion !== input.expectedPipelineVersion
  ) {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
  if (input.mediaType === "application/pdf" && manifest.canonicalMediaType !== "application/pdf") {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
  if (input.mediaType.startsWith("image/") && manifest.canonicalMediaType !== input.mediaType) {
    throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
  }
  return manifest;
}

export async function parseDocumentWithAiPlane(
  config: AiPlaneParseConfig,
  input: {
    workspaceKey: string;
    profile: ParseProfile;
    parseJobKey?: string | undefined;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
    expectedPipelineVersion?: string | undefined;
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<AiPlaneParseResult> {
  if (!opaqueKeySchema.safeParse(input.workspaceKey).success) {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
  if (
    !config.baseUrl.trim() ||
    !config.token.trim() ||
    signingKey(config.signingSecret).byteLength !== 32
  ) {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
  const timeoutMs = input.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
  if (input.bytes.byteLength > 100 * 1024 * 1024) {
    throw new AiPlaneParseError("DOCUMENT_LIMIT_EXCEEDED", false);
  }
  const pollIntervals = (
    config.pollIntervalsMs && config.pollIntervalsMs.length > 0
      ? config.pollIntervalsMs
      : DEFAULT_POLL_INTERVALS_MS
  ).filter((value) => Number.isFinite(value) && value >= 0);
  if (pollIntervals.length === 0) pollIntervals.push(0);

  const inputChecksum = sha256Hex(input.bytes);
  const parseJobKey =
    input.parseJobKey && opaqueKeySchema.safeParse(input.parseJobKey).success
      ? input.parseJobKey
      : sha256Hex(
          `${input.profile}:${input.workspaceKey}:${inputChecksum}:${randomUUID()}:${Date.now()}`,
        );
  const correlationId = randomUUID();
  const context: OperationContext = {
    config,
    workspaceKey: input.workspaceKey,
    deadline: Date.now() + timeoutMs,
    signal: input.signal,
    parseJobKey,
    correlationId,
  };
  const createPath = `/v1/workspaces/${input.workspaceKey}/parse-jobs`;
  const jobPath = `${createPath}/${parseJobKey}`;
  const metadata = {
    parseJobKey,
    filename: sanitizeParseFilename(input.filename, input.mediaType),
    mediaType: input.mediaType,
    inputChecksum,
    parseProfile: input.profile,
  };
  const { body, contentType } = buildMultipart(metadata, input.bytes);
  const createIdempotencyKey = stableUuid(`${input.workspaceKey}:${parseJobKey}:create:v1`);
  const deleteIdempotencyKey = stableUuid(`${input.workspaceKey}:${parseJobKey}:delete:v1`);
  let primaryError: unknown = null;
  try {
    const initial = await createTask(context, body, contentType, createPath, createIdempotencyKey);
    const terminal = await waitForCompletion(context, initial, jobPath, pollIntervals);
    if (typeof terminal === "object") return terminal;

    const manifestResponse = await signedFetch(
      context,
      "GET",
      `${jobPath}/manifest`,
      new Uint8Array(),
    );
    if (!manifestResponse.ok) throw await errorFromResponse(manifestResponse);
    const manifest = validateManifest(
      await readJsonBounded(manifestResponse, MAX_JSON_BYTES, context.signal),
      {
        parseJobKey,
        inputChecksum,
        mediaType: input.mediaType,
        expectedPipelineVersion: input.expectedPipelineVersion,
      },
    );
    const artifactPath = `${jobPath}/artifacts/${manifest.artifacts.markdown}`;
    const artifactResponse = await signedFetch(context, "GET", artifactPath, new Uint8Array());
    if (!artifactResponse.ok) throw await errorFromResponse(artifactResponse);
    const mediaType = artifactResponse.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (mediaType !== "text/markdown") {
      await artifactResponse.body?.cancel().catch(() => undefined);
      throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
    }
    const markdownBytes = await readBoundedBytes(
      artifactResponse,
      MAX_MARKDOWN_BYTES,
      context.signal,
    );
    if (sha256Hex(markdownBytes) !== manifest.markdownChecksum) {
      throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
    }
    let markdown: string;
    try {
      markdown = new TextDecoder("utf-8", { fatal: true }).decode(markdownBytes);
    } catch {
      throw new AiPlaneParseError("FAST_PARSER_INVALID_RESPONSE", false);
    }
    if (!markdown.trim()) throw new AiPlaneParseError("FAST_PARSER_EMPTY_OUTPUT", false);
    return { status: "completed", markdown, manifest };
  } catch (error) {
    if (error instanceof Error && error.message === "PARSE_ABORTED") {
      primaryError = error;
      throw error;
    }
    if (input.signal?.aborted) {
      const aborted = new Error("PARSE_ABORTED");
      primaryError = aborted;
      throw aborted;
    }
    if (error instanceof AiPlaneParseError) {
      primaryError = error;
      throw error;
    }
    const mapped =
      Date.now() >= context.deadline
        ? new AiPlaneParseError("PROCESSING_TIMEOUT", true)
        : new AiPlaneParseError("PARSER_UNAVAILABLE", true);
    primaryError = mapped;
    throw mapped;
  } finally {
    try {
      const cleanupContext: OperationContext = {
        ...context,
        deadline: Date.now() + 5_000,
        signal: undefined,
      };
      const response = await signedFetch(cleanupContext, "DELETE", jobPath, new Uint8Array(), {
        idempotencyKey: deleteIdempotencyKey,
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok && response.status !== 404) {
        console.warn(`AI_PLANE_PARSE_CLEANUP_FAILED status=${String(response.status)}`);
      }
    } catch {
      if (primaryError === null) {
        console.warn("AI_PLANE_PARSE_CLEANUP_FAILED status=unavailable");
      }
    }
  }
}

function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("REQUIRED_VALUE_MISSING");
  return value;
}
