import "server-only";

import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ProtocolError } from "@modelcontextprotocol/client";
import { decryptCredential, credentialKeyFromEnv } from "./crypto";
import { mcpEndpointOptions, prepareMcpEndpoint } from "./endpoint-policy";
import { validateToolSchema } from "./policy";
import { sanitizeTrace } from "./sanitize";
import type { McpCallResult, McpConnectionSecret, McpDiscoveredTool, McpHealth } from "./types";

const HEALTH_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
const DOCUMENT_FORMATS = new Set(["pdf", "jpeg", "jpg", "png", "docx", "txt"]);
const MCP_INVALID_PARAMS = -32_602;
const VALIDATION_FEEDBACK_MAX = 500;

function normalizeAttachmentRequirements(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<
    string,
    {
      required: boolean;
      format: string[];
      maxBytes: number;
    }
  > = {};
  for (const [fieldKey, raw] of Object.entries(value).slice(0, 10)) {
    if (
      !/^[a-z][a-z0-9_]{0,63}$/.test(fieldKey) ||
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw)
    )
      continue;
    const item = raw as Record<string, unknown>;
    const format = Array.isArray(item.format)
      ? [
          ...new Set(
            item.format
              .filter(
                (entry): entry is string =>
                  typeof entry === "string" && DOCUMENT_FORMATS.has(entry.toLowerCase()),
              )
              .map((entry) => entry.toLowerCase()),
          ),
        ].slice(0, 8)
      : [];
    const maxBytes =
      typeof item.maxBytes === "number" &&
      Number.isInteger(item.maxBytes) &&
      item.maxBytes > 0 &&
      item.maxBytes <= 20 * 1024 * 1024
        ? item.maxBytes
        : null;
    if (format.length === 0 || maxBytes === null) continue;
    output[fieldKey] = {
      required: item.required === true,
      format,
      maxBytes,
    };
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

function normalizeValidationTool(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,120}$/.test(value) ? value : undefined;
}

function normalizeServiceCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z0-9_:-]{0,79}$/.test(value) ? value : undefined;
}

function normalizeOperationRole(
  value: unknown,
): "requirements" | "validation" | "submission" | "status" | undefined {
  return value === "requirements" ||
    value === "validation" ||
    value === "submission" ||
    value === "status"
    ? value
    : undefined;
}

function errorMessage(error: unknown) {
  void error;
  return "MCP request failed";
}

function looksLikeValidationFeedback(value: string): boolean {
  return /validation|validasi|invalid|tidak valid|parameter|argument|argumen|required|wajib|schema|format|enum|field/i.test(
    value,
  );
}

function boundedValidationFeedback(value: unknown): string | undefined {
  const sanitized = sanitizeTrace(value);
  if (typeof sanitized !== "string") return undefined;
  const feedback = sanitized
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, VALIDATION_FEEDBACK_MAX);
  return feedback && looksLikeValidationFeedback(feedback) ? feedback : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").slice(0, 20)
    : [];
}

function validationFeedbackFromStructured(value: unknown): string | undefined {
  const envelope = asRecord(value);
  if (!envelope) return undefined;
  const data = asRecord(envelope.data);
  const error = asRecord(envelope.error);
  const details = asRecord(error?.details);
  const fields = stringList(data?.missing_fields ?? details?.fields);
  const issues = stringList(data?.issues ?? details?.issues);
  const feedback = [...issues, ...(fields.length > 0 ? [`field: ${fields.join(", ")}`] : [])].join(
    "; ",
  );
  if (feedback) return boundedValidationFeedback(`MCP validation: ${feedback}`);
  if (error) {
    const code = typeof error.code === "string" ? error.code : "";
    const message = typeof error.message === "string" ? error.message : "";
    return boundedValidationFeedback(`${code}: ${message}`);
  }
  return undefined;
}

function validationFeedbackFromToolResult(result: unknown): string | undefined {
  if (
    !result ||
    typeof result !== "object" ||
    !Array.isArray((result as { content?: unknown }).content)
  ) {
    return undefined;
  }
  const structured = validationFeedbackFromStructured(
    (result as { structuredContent?: unknown }).structuredContent,
  );
  if (structured) return structured;
  const text = (result as { content: unknown[] }).content
    .map((item) =>
      item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string"
        ? (item as { text: string }).text
        : null,
    )
    .filter((item): item is string => item !== null)
    .join(" ");
  try {
    const parsed = JSON.parse(text) as unknown;
    const structuredText = validationFeedbackFromStructured(parsed);
    if (structuredText) return structuredText;
  } catch {
    // Fall back to bounded text for servers that do not return JSON content.
  }
  return boundedValidationFeedback(text);
}

function validationFeedbackFromError(error: unknown): string | undefined {
  if (!(error instanceof ProtocolError) || error.code !== MCP_INVALID_PARAMS) return undefined;
  return boundedValidationFeedback(error.message);
}
async function withClient<T>(
  connection: McpConnectionSecret,
  timeout: number,
  signal: AbortSignal | undefined,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const prepared = await prepareMcpEndpoint(
    connection.endpoint,
    mcpEndpointOptions(connection.referenceAdapter, timeout),
  );
  signal?.throwIfAborted();
  const bearer =
    connection.authType === "bearer_token" &&
    connection.encryptedCredential &&
    connection.credentialIv &&
    connection.credentialTag
      ? decryptCredential(
          {
            ciphertext: connection.encryptedCredential,
            iv: connection.credentialIv,
            tag: connection.credentialTag,
          },
          credentialKeyFromEnv(),
        )
      : undefined;
  const headers = bearer ? { Authorization: `Bearer ${bearer}` } : undefined;
  const transport = new StreamableHTTPClientTransport(prepared.endpoint, {
    fetch: prepared.fetch,
    requestInit: headers ? { headers } : undefined,
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  const client = new Client(
    { name: "gov-agent-platform", version: "0.1.0" },
    // Negotiate the 2026-07-28 revision when the institution server offers it.
    { versionNegotiation: { mode: "auto" } },
  );
  const onAbort = () => {
    // Fire-and-forget close on abort; the finally block below closes again.
    // The SDK close() is idempotent, so the intentional double-close is safe
    // and ensures transports are torn down even when abort races completion.
    void client.close().catch(() => undefined);
    void prepared.close().catch(() => undefined);
  };
  try {
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    signal?.throwIfAborted();
    await client.connect(transport, { timeout });
    signal?.throwIfAborted();
    return await work(client);
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    await client.close().catch(() => undefined);
    await prepared.close().catch(() => undefined);
  }
}

export async function checkMcpConnection(connection: McpConnectionSecret): Promise<McpHealth> {
  const checkedAt = new Date().toISOString();
  try {
    await withClient(connection, HEALTH_TIMEOUT_MS, undefined, (client) =>
      client.ping({ timeout: HEALTH_TIMEOUT_MS }),
    );
    return { status: "healthy", checkedAt, metadata: { transport: "streamable-http" } };
  } catch (error) {
    return {
      status: "unhealthy",
      checkedAt,
      metadata: sanitizeTrace({ error: errorMessage(error) }) as Record<string, unknown>,
    };
  }
}

export async function discoverTools(connection: McpConnectionSecret): Promise<McpDiscoveredTool[]> {
  let response;
  try {
    response = await withClient(connection, HEALTH_TIMEOUT_MS, undefined, (client) =>
      client.listTools({}, { timeout: HEALTH_TIMEOUT_MS }),
    );
  } catch (error) {
    void error;
    throw new Error("MCP discovery failed");
  }
  if (response.tools.length > 100) throw new Error("MCP discovery returned too many tools");
  return response.tools.map((tool) => {
    if (
      !/^[a-zA-Z0-9_.:-]{1,120}$/.test(tool.name) ||
      !validateToolSchema(tool.inputSchema) ||
      Buffer.byteLength(JSON.stringify(tool.inputSchema), "utf8") > 32 * 1024
    )
      throw new Error("MCP discovery returned an invalid tool schema");
    const meta = (tool as Record<string, unknown>)._meta as Record<string, unknown> | undefined;
    const annotations = (tool as { annotations?: Record<string, unknown> }).annotations;
    const documentPolicy =
      meta?.["gov.gemastik/documentPolicy"] ?? annotations?.["gov.gemastik/documentPolicy"];
    const validationTool = normalizeValidationTool(
      meta?.["gov.gemastik/validationTool"] ?? annotations?.["gov.gemastik/validationTool"],
    );
    const serviceCode = normalizeServiceCode(
      meta?.["gov.gemastik/serviceCode"] ?? annotations?.["gov.gemastik/serviceCode"],
    );
    const operationRole = normalizeOperationRole(
      meta?.["gov.gemastik/operationRole"] ?? annotations?.["gov.gemastik/operationRole"],
    );
    const safeMetadata = sanitizeTrace({
      annotations: tool.annotations,
      execution: tool.execution,
      title: tool.title,
    }) as Record<string, unknown>;
    const attachmentRequirements = normalizeAttachmentRequirements(documentPolicy);
    return {
      name: tool.name,
      description: (tool.description ?? "").slice(0, 2000),
      inputSchema: tool.inputSchema,
      capabilityMetadata: {
        ...safeMetadata,
        ...(validationTool ? { validationTool } : {}),
        ...(serviceCode ? { serviceCode } : {}),
        ...(operationRole ? { operationRole } : {}),
        ...(attachmentRequirements ? { attachmentRequirements } : {}),
      },
    };
  });
}

async function invokeMcpTool(
  connection: McpConnectionSecret,
  name: string,
  input: unknown,
  mutation: boolean,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<McpCallResult> {
  const dispatchState = { dispatched: false };
  try {
    const result = await withClient(connection, CALL_TIMEOUT_MS, signal, async (client) => {
      signal?.throwIfAborted();
      dispatchState.dispatched = true;
      return client.callTool(
        {
          name,
          arguments: (input && typeof input === "object" && !Array.isArray(input)
            ? input
            : {}) as Record<string, unknown>,
          _meta: idempotencyKey ? { idempotencyKey } : undefined,
        },
        {
          timeout: CALL_TIMEOUT_MS,
          maxTotalTimeout: CALL_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        },
      );
    });
    if (result.isError) {
      const validationFeedback = validationFeedbackFromToolResult(result);
      return validationFeedback
        ? { status: "error", error: "MCP validation failed", validationFeedback, retryable: true }
        : { status: "error", error: "MCP tool rejected the request", retryable: false };
    }
    return { status: "success", result, retryable: false };
  } catch (error) {
    if (signal?.aborted)
      return {
        status: "error",
        error: "MCP request cancelled",
        retryable: !mutation && !dispatchState.dispatched,
      };
    const validationFeedback = validationFeedbackFromError(error);
    if (validationFeedback) {
      return {
        status: "error",
        error: "MCP validation failed",
        validationFeedback,
        retryable: true,
      };
    }
    if (error instanceof ProtocolError)
      return { status: "error", error: "MCP tool rejected the request", retryable: false };
    if (mutation && dispatchState.dispatched)
      return {
        status: "unknown",
        retryable: false,
        verificationHint: "Verify the external system before attempting another mutation.",
      };
    return {
      status: "error",
      error: errorMessage(error),
      retryable: !mutation && !dispatchState.dispatched,
    };
  }
}

export async function callMcpTool(
  connection: McpConnectionSecret,
  name: string,
  input: unknown,
  mutation: boolean,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<McpCallResult> {
  const response = await invokeMcpTool(connection, name, input, mutation, idempotencyKey, signal);
  return response.status === "success"
    ? { ...response, result: sanitizeTrace(response.result) }
    : response;
}

/**
 * Server-only path for a caller that validates and redacts a structured tool
 * response before returning it across a trust boundary. Do not forward result
 * values from this function to a client, trace, or persistence layer.
 */
export function callMcpToolForServerParsing(
  connection: McpConnectionSecret,
  name: string,
  input: unknown,
  mutation: boolean,
  idempotencyKey?: string,
  signal?: AbortSignal,
): Promise<McpCallResult> {
  return invokeMcpTool(connection, name, input, mutation, idempotencyKey, signal);
}
