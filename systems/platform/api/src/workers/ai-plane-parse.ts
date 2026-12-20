import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";

export type AiPlaneParseConfig = {
  baseUrl: string;
  token: string;
  signingSecret: string;
  timeoutMs?: number | undefined;
};

export type AiPlaneParseResult =
  { status: "completed"; markdown: string } | { status: "quality_floor_not_met"; markdown: null };

const statusResponseSchema = z.object({
  status: z.string().optional(),
  failure: z
    .object({
      code: z.string().optional(),
      retryable: z.boolean().optional(),
    })
    .nullish(),
});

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

function signHeaders(input: {
  method: string;
  path: string;
  body: Uint8Array;
  workspaceKey: string;
  idempotencyKey: string;
  token: string;
  signingSecret: string;
}): Record<string, string> {
  const secret = Buffer.from(input.signingSecret, "base64");
  if (secret.byteLength !== 32) {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
  }
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomUUID();
  const correlationId = randomUUID();
  const canonical = [
    input.method.toUpperCase(),
    input.path,
    sha256Hex(input.body),
    timestamp,
    nonce,
    correlationId,
    input.workspaceKey,
    input.idempotencyKey,
    "1",
  ].join("\n");
  const signature = createHmac("sha256", secret).update(canonical).digest("hex");
  return {
    Authorization: `Bearer ${input.token}`,
    "X-Gemastik-Timestamp": timestamp,
    "X-Gemastik-Nonce": nonce,
    "X-Gemastik-Correlation-Id": correlationId,
    "X-Gemastik-Workspace-Key": input.workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
    ...(input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : {}),
  };
}

function buildMultipart(
  metadata: Record<string, unknown>,
  file: Uint8Array,
): {
  body: Uint8Array;
  contentType: string;
} {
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

async function signedFetch(
  config: AiPlaneParseConfig,
  method: string,
  path: string,
  workspaceKey: string,
  body: Uint8Array,
  contentType?: string,
  idempotencyKey = "",
): Promise<Response> {
  const headers = signHeaders({
    method,
    path,
    body,
    workspaceKey,
    idempotencyKey,
    token: config.token,
    signingSecret: config.signingSecret,
  });
  return fetch(`${config.baseUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: {
      ...headers,
      ...(contentType ? { "content-type": contentType } : {}),
    },
    body: body.length > 0 ? Buffer.from(body) : null,
    signal: AbortSignal.timeout(config.timeoutMs ?? 60_000),
  });
}

export async function parseDocumentWithAiPlane(
  config: AiPlaneParseConfig,
  input: {
    conversationId: string;
    attachmentId: string;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
  },
): Promise<AiPlaneParseResult> {
  const workspaceKey = sha256Hex(`chat-attachments:${input.conversationId}`);
  const inputChecksum = sha256Hex(input.bytes);
  const parseJobKey = sha256Hex(`${input.attachmentId}:${inputChecksum}:${randomUUID()}`);
  const createPath = `/v1/workspaces/${workspaceKey}/parse-jobs`;
  const jobPath = `${createPath}/${parseJobKey}`;

  const metadata = {
    parseJobKey,
    filename: input.filename.slice(0, 180) || "document.pdf",
    mediaType: input.mediaType,
    inputChecksum,
    parseProfile: "chat-fast",
  };
  const { body, contentType } = buildMultipart(metadata, input.bytes);

  let createResp: Response;
  try {
    createResp = await signedFetch(
      config,
      "POST",
      createPath,
      workspaceKey,
      body,
      contentType,
      randomUUID(),
    );
  } catch {
    throw new AiPlaneParseError("PARSER_UNAVAILABLE", true);
  }
  if (!createResp.ok) {
    throw new AiPlaneParseError(
      createResp.status >= 500 ? "PARSER_UNAVAILABLE" : "PROCESSING_FAILED",
      createResp.status >= 500,
    );
  }

  try {
    const deadline = Date.now() + 180_000;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new AiPlaneParseError("PROCESSING_TIMEOUT", true);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      let statusResp: Response;
      try {
        statusResp = await signedFetch(config, "GET", jobPath, workspaceKey, new Uint8Array());
      } catch {
        throw new AiPlaneParseError("PARSER_UNAVAILABLE", true);
      }
      if (!statusResp.ok) {
        throw new AiPlaneParseError("PARSER_UNAVAILABLE", true);
      }
      const statusJson = statusResponseSchema.parse(await statusResp.json());
      if (statusJson.status === "completed") {
        break;
      }
      if (statusJson.status === "failed") {
        const code = statusJson.failure?.code ?? "PROCESSING_FAILED";
        if (code === "QUALITY_FLOOR_NOT_MET") {
          return { status: "quality_floor_not_met", markdown: null };
        }
        throw new AiPlaneParseError(code, Boolean(statusJson.failure?.retryable));
      }
    }

    const artifactResp = await signedFetch(
      config,
      "GET",
      `${jobPath}/artifacts/markdown`,
      workspaceKey,
      new Uint8Array(),
    );
    if (!artifactResp.ok) {
      throw new AiPlaneParseError("PROCESSING_FAILED", true);
    }
    const markdown = await artifactResp.text();
    return { status: "completed", markdown };
  } finally {
    await signedFetch(
      config,
      "DELETE",
      jobPath,
      workspaceKey,
      new Uint8Array(),
      undefined,
      randomUUID(),
    ).catch(() => undefined);
  }
}
