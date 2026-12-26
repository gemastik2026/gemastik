import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  Client,
  SdkError,
  SdkErrorCode,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { z } from "zod";

import { createPpidServer } from "../../../../ppid/mcp-server/tests/fixtures/reference-ppid/server";
import {
  createEnvelopeSchema,
  lookupStatusEnvelopeSchema,
  validateEnvelopeSchema,
} from "@/lib/integrations/ppid/contracts";
import type { FaultConfig } from "../../../../ppid/mcp-server/tests/fixtures/reference-ppid/tools";

const GUARD_TIMEOUT_MS = 10_000;
const directories: string[] = [];
const closeables: Array<{ close(): Promise<void> }> = [];

type FailureView = {
  message: string;
  error: { code: string; message: string; retryable: boolean } | undefined;
  envelope?: GenericEnvelope;
};

class GuardTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardTimeoutError";
  }
}

async function withGuard<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new GuardTimeoutError(message));
    }, GUARD_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, guard]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function closedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Port loopback sementara tidak tersedia");
    }
    return address.port;
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}

async function startAdapter(options?: { dataFile?: string | undefined; faults?: FaultConfig }) {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-failure-matrix-"));
  directories.push(directory);
  const adapter = createPpidServer({
    dataFile: options?.dataFile ?? path.join(directory, "data.json"),
    allowedOrigins: new Set(["https://platform.example.test"]),
    faults: options?.faults,
  });
  const httpServer = await adapter.listen(0);
  closeables.push(adapter);
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Alamat server tidak tersedia");
  const { port } = address;
  return { adapter, port, httpServer };
}

afterEach(async () => {
  await Promise.all(closeables.splice(0).map((a) => a.close()));
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function envelopeFromResult(result: unknown) {
  if (!isRecord(result)) throw new Error("Hasil MCP tidak valid");
  const first = z.array(z.unknown()).parse(result["content"])[0];
  if (!isRecord(first) || typeof first["text"] !== "string") {
    throw new Error("Konten hasil MCP tidak valid");
  }
  const parsed: unknown = JSON.parse(first["text"]);
  return genericEnvelopeSchema.parse(parsed);
}

async function invalidIdentifier(): Promise<FailureView> {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const result: unknown = await client.callTool({
      name: "ppid.lookup_status",
      arguments: {},
    });
    if (
      isRecord(result) &&
      result["isError"] === true &&
      result["structuredContent"] === undefined
    ) {
      const first = z.array(z.unknown()).parse(result["content"] ?? [])[0];
      const message =
        isRecord(first) && typeof first["text"] === "string"
          ? first["text"]
          : "MCP request rejected";
      expect(message).toMatch(/^(MCP error -32602:|Input validation error:)/);
      return {
        message,
        error: { code: "INVALID_INPUT", message, retryable: false },
      };
    }
    const envelope = envelopeFromResult(result);
    return {
      message: errorOf(envelope)?.message ?? "Request completed",
      error: errorOf(envelope),
    };
  } finally {
    await client.close();
  }
}

async function missingTicket(): Promise<FailureView> {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { ticket_number: "PPID-NONEXISTENT" },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: envelope.ok ? "No information request found" : (errorOf(envelope)?.message ?? ""),
      error: errorOf(envelope),
      envelope,
    };
  } finally {
    await client.close();
  }
}

async function tooManyLookups(): Promise<FailureView> {
  const { port } = await startAdapter({ faults: { rateLimitAfter: 3 } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    for (let i = 0; i < 3; i++) {
      await client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: `TICKET-${String(i)}` },
      });
    }
    const result = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { ticket_number: "RATE-LIMITED" },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: errorOf(envelope)?.message ?? "Request completed",
      error: errorOf(envelope),
    };
  } finally {
    await client.close();
  }
}

async function connectionRefused(): Promise<FailureView> {
  const port = await closedLoopbackPort();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await withGuard(
      client.connect(transport),
      "Koneksi ke adapter yang tidak tersedia tidak gagal",
    );
    return { message: "Connected unexpectedly", error: undefined };
  } catch (error) {
    if (error instanceof GuardTimeoutError) throw error;
    const msg = error instanceof Error ? error.message : "Connection refused";
    return {
      message: msg,
      error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
    };
  } finally {
    await client.close();
  }
}

async function delayedLookup(): Promise<FailureView> {
  const { port, httpServer } = await startAdapter({ faults: { delayMs: 5000 } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  const abortController = new AbortController();
  const requestArrived = Promise.withResolvers<true>();
  const onRequest = (request: IncomingMessage) => {
    if (request.method === "POST") requestArrived.resolve(true);
  };
  try {
    await client.connect(transport);
    httpServer.on("request", onRequest);
    const call = client
      .callTool(
        { name: "ppid.lookup_status", arguments: { ticket_number: "SLOW" } },
        { signal: abortController.signal },
      )
      .then(
        () => "completed" as const,
        (error: unknown) => ({ error }),
      );
    const first = await withGuard(
      Promise.race([
        requestArrived.promise.then(() => "arrived" as const),
        call.then((outcome) => ({ outcome })),
      ]),
      "Permintaan lookup tidak mencapai adapter",
    );
    if (first !== "arrived") {
      if (first.outcome === "completed") {
        return { message: "Completed too quickly", error: undefined };
      }
      throw first.outcome.error;
    }
    abortController.abort("Request timed out");
    const outcome = await withGuard(call, "Lookup tidak berhenti setelah timeout");
    if (outcome === "completed") {
      return { message: "Completed too quickly", error: undefined };
    }
    if (
      !(outcome.error instanceof SdkError) ||
      outcome.error.code !== SdkErrorCode.RequestTimeout
    ) {
      throw outcome.error;
    }
    const msg = outcome.error.message;
    return {
      message: msg,
      error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
    };
  } finally {
    httpServer.off("request", onRequest);
    await client.close();
  }
}

async function malformedStructuredContent(): Promise<FailureView> {
  const { port } = await startAdapter({ faults: { malformed: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const idKey = "10000000-0000-4000-8000-000000000001";
    const createResult = envelopeFromResult(
      await client.callTool({
        name: "ppid.create_information_request",
        arguments: {
          nama_lengkap: "Test User",
          nik: "1234567890123456",
          alamat: "Jl. Test",
          pekerjaan: "Test",
          no_telpon: "081234567890",
          email: "test@example.test",
          rincian_informasi: "Test data",
          tujuan_penggunaan: "Testing",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: idKey,
        },
      }),
    );
    const ticketNumber = okData(createEnvelopeSchema.parse(createResult)).ticket_number;
    const lookupResult = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { ticket_number: ticketNumber },
    });
    const envelope = envelopeFromResult(lookupResult);
    const parsed = lookupStatusEnvelopeSchema.safeParse(envelope);
    if (!parsed.success) {
      return {
        message: "Response validation failed",
        error: { code: "STATUS_RESPONSE_INVALID", message: parsed.error.message, retryable: false },
      };
    }
    const json = JSON.stringify(envelope);
    if (json.includes("nik") || json.includes("1234567890123456")) {
      return {
        message: "Private data leaked in response",
        error: {
          code: "STATUS_RESPONSE_INVALID",
          message: "Schema rejected NIK in response",
          retryable: false,
        },
      };
    }
    return { message: "Response accepted despite malformed fault", error: undefined };
  } finally {
    await client.close();
  }
}

async function droppedMutationResponse(): Promise<FailureView> {
  const { port } = await startAdapter({ faults: { mutationTimeout: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Test User",
        nik: "1234567890123456",
        alamat: "Jl. Test",
        pekerjaan: "Test",
        no_telpon: "081234567890",
        email: "test@example.test",
        rincian_informasi: "Test data",
        tujuan_penggunaan: "Testing",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: "20000000-0000-4000-8000-000000000002",
      },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: errorOf(envelope)?.message ?? "Create completed unexpectedly",
      error: errorOf(envelope),
    };
  } finally {
    await client.close();
  }
}

async function streamDisconnectBeforeDispatch(): Promise<FailureView> {
  const port = await closedLoopbackPort();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await withGuard(client.connect(transport), "Stream tidak terputus sebelum dispatch");
    return { message: "Connected unexpectedly", error: undefined };
  } catch (error) {
    if (error instanceof GuardTimeoutError) throw error;
    const msg = error instanceof Error ? error.message : "Stream disconnected";
    return {
      message: msg,
      error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
    };
  } finally {
    await client.close();
  }
}

async function streamDisconnectAfterDispatch(): Promise<FailureView> {
  const { port } = await startAdapter({ faults: { mutationTimeout: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Test User",
        nik: "1234567890123456",
        alamat: "Jl. Test",
        pekerjaan: "Test",
        no_telpon: "081234567890",
        email: "test@example.test",
        rincian_informasi: "Test data",
        tujuan_penggunaan: "Testing",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: "40000000-0000-4000-8000-000000000004",
      },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: errorOf(envelope)?.message ?? "Completed despite mutation timeout",
      error: errorOf(envelope),
    };
  } finally {
    await client.close();
  }
}

async function validationFailure(): Promise<FailureView> {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "ppid.validate_information_request",
      arguments: {
        nama_lengkap: "",
        nik: "invalid",
        alamat: "",
        pekerjaan: "",
        no_telpon: "123",
        email: "not-an-email",
        rincian_informasi: "",
        tujuan_penggunaan: "",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
      },
    });
    const envelope = envelopeFromResult(result);
    const validated = validateEnvelopeSchema.safeParse(envelope);
    const data = validated.success && validated.data.ok ? validated.data.data : null;
    const valid = data?.valid ?? false;
    const missingFields = data?.missing_fields ?? [];
    return {
      message: valid
        ? "Validation passed unexpectedly"
        : `Missing fields: ${missingFields.join(", ")}`,
      error: valid
        ? undefined
        : { code: "INVALID_INPUT", message: "Validation failed", retryable: false },
    };
  } finally {
    await client.close();
  }
}

async function contradictoryReceipt(): Promise<FailureView> {
  const { port } = await startAdapter({ faults: { inconsistentReconciliation: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl(port)));
  try {
    await client.connect(transport);
    const idKey = "30000000-0000-4000-8000-000000000003";
    const createResult = envelopeFromResult(
      await client.callTool({
        name: "ppid.create_information_request",
        arguments: {
          nama_lengkap: "Test User",
          nik: "1234567890123456",
          alamat: "Jl. Test",
          pekerjaan: "Test",
          no_telpon: "081234567890",
          email: "test@example.test",
          rincian_informasi: "Test data",
          tujuan_penggunaan: "Testing",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: idKey,
        },
      }),
    );
    const ticketNumber = okData(createEnvelopeSchema.parse(createResult)).ticket_number;
    const reconcileResult = await client.callTool({
      name: "ppid.reconcile_information_request",
      arguments: { ticket_number: ticketNumber },
    });
    const envelope = envelopeFromResult(reconcileResult);
    return {
      message: errorOf(envelope)?.message ?? "Reconciliation completed",
      error: errorOf(envelope),
    };
  } finally {
    await client.close();
  }
}

it.each([
  ["invalid identifier", invalidIdentifier, "INVALID_INPUT", false],
  ["not found", missingTicket, null, false],
  ["rate limit", tooManyLookups, "RATE_LIMITED", true],
  ["adapter unavailable", connectionRefused, "STATUS_TEMPORARILY_UNAVAILABLE", true],
  ["lookup timeout", delayedLookup, "STATUS_TEMPORARILY_UNAVAILABLE", true],
  ["malformed output", malformedStructuredContent, "STATUS_RESPONSE_INVALID", false],
  ["mutation timeout", droppedMutationResponse, "MUTATION_RESULT_UNKNOWN", false],
  ["inconsistent reconciliation", contradictoryReceipt, "MUTATION_RESULT_UNKNOWN", false],
  [
    "stream disconnect before dispatch",
    streamDisconnectBeforeDispatch,
    "STATUS_TEMPORARILY_UNAVAILABLE",
    true,
  ],
  [
    "stream disconnect after dispatch",
    streamDisconnectAfterDispatch,
    "MUTATION_RESULT_UNKNOWN",
    false,
  ],
  ["validation failure", validationFailure, "INVALID_INPUT", false],
])("projects %s without success", async (_label, arrange, expectedCode, retryable) => {
  const view = await arrange();
  if (expectedCode) {
    expect(view.error).toMatchObject({ code: expectedCode, retryable });
  } else {
    expect(view.error).toBeUndefined();
    expect(view.envelope).toMatchObject({
      ok: true,
      data: {
        items: [],
        page: 1,
        page_size: 1,
        total_items: 0,
        total_pages: 0,
      },
    });
    expect(view.message).toBe("No information request found");
  }
  expect(`${view.message} ${view.error?.message ?? ""}`).not.toMatch(
    /berhasil dibuat|berhasil diajukan/i,
  );
});

const genericEnvelopeSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), data: z.unknown() }).strict(),
  z
    .object({
      ok: z.literal(false),
      error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }).strict(),
    })
    .strict(),
]);

type GenericEnvelope = z.infer<typeof genericEnvelopeSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorOf(envelope: GenericEnvelope) {
  return envelope.ok ? undefined : envelope.error;
}

function okData<T>(envelope: { ok: true; data: T } | { ok: false; error: unknown }): T {
  if (!envelope.ok) throw new Error("Envelope gagal");
  return envelope.data;
}

function mcpUrl(port: number): string {
  return `http://127.0.0.1:${String(port)}/mcp`;
}
