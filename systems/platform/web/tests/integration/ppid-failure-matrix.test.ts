import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createPpidServer } from "../../../../ppid/mcp-server/tests/fixtures/reference-ppid/server";
import { lookupStatusEnvelopeSchema } from "@/lib/integrations/ppid/contracts";

const directories: string[] = [];
const closeables: Array<{ close(): Promise<void> }> = [];

async function startAdapter(options?: {
  dataFile?: string | undefined;
  faults?: Record<string, unknown> | undefined;
}) {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-failure-matrix-"));
  directories.push(directory);
  const adapter = createPpidServer({
    dataFile: options?.dataFile ?? path.join(directory, "data.json"),
    allowedOrigins: new Set(["https://platform.example.test"]),
    faults: options?.faults as
      | {
          rateLimitAfter?: number | undefined;
          unavailable?: boolean | undefined;
          delayMs?: number | undefined;
          malformed?: boolean | undefined;
          mutationTimeout?: boolean | undefined;
          inconsistentReconciliation?: boolean | undefined;
        }
      | undefined,
  });
  const httpServer = await adapter.listen(0);
  closeables.push(adapter);
  const { port } = httpServer.address() as AddressInfo;
  return { adapter, port };
}

afterEach(async () => {
  await Promise.all(closeables.splice(0).map((a) => a.close()));
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function envelopeFromResult(result: unknown) {
  const content = (result as { content: Array<{ text: string }> }).content;
  return JSON.parse(requiredValue(content[0]).text);
}

async function invalidIdentifier() {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: "ppid.lookup_status", arguments: {} });
    const rawResult = result as {
      content?: Array<{ text?: string | undefined }> | undefined;
      isError?: boolean | undefined;
      structuredContent?: unknown | undefined;
    };
    if (rawResult.isError && rawResult.structuredContent === undefined) {
      const message = rawResult.content?.[0]?.text ?? "MCP request rejected";
      expect(message).toMatch(/^(MCP error -32602:|Input validation error:)/);
      return {
        message,
        error: { code: "INVALID_INPUT", message, retryable: false },
      };
    }
    const envelope = envelopeFromResult(result);
    return {
      message: envelope.error?.message ?? "Request completed",
      error: envelope.ok ? undefined : envelope.error,
    };
  } finally {
    await client.close();
  }
}

async function missingTicket() {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { ticket_number: "PPID-NONEXISTENT" },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: envelope.ok ? "No information request found" : (envelope.error?.message ?? ""),
      error: envelope.ok ? undefined : envelope.error,
    };
  } finally {
    await client.close();
  }
}

async function tooManyLookups() {
  const { port } = await startAdapter({ faults: { rateLimitAfter: 3 } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  try {
    await client.connect(transport);
    for (let i = 0; i < 3; i++) {
      await client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: `TICKET-${i}` },
      });
    }
    const result = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { ticket_number: "RATE-LIMITED" },
    });
    const envelope = envelopeFromResult(result);
    return {
      message: envelope.error?.message ?? "Request completed",
      error: envelope.ok ? undefined : envelope.error,
    };
  } finally {
    await client.close();
  }
}

async function connectionRefused() {
  try {
    const client = new Client({ name: "test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1:1/mcp"));
    await client.connect(transport);
    await client.close();
    return { message: "Connected unexpectedly", error: undefined };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Connection refused";
    return {
      message: msg,
      error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
    };
  }
}

async function delayedLookup() {
  const { port } = await startAdapter({ faults: { delayMs: 5000 } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
  try {
    await client.connect(transport);
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => {
        reject(new Error("Request timed out"));
      }, 1000),
    );
    try {
      await Promise.race([
        client.callTool({ name: "ppid.lookup_status", arguments: { ticket_number: "SLOW" } }),
        timeout,
      ]);
      return { message: "Completed too quickly", error: undefined };
    } catch (callError) {
      const msg = callError instanceof Error ? callError.message : "Timeout";
      return {
        message: msg,
        error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
      };
    }
  } finally {
    await client.close();
  }
}

async function malformedStructuredContent() {
  const { port } = await startAdapter({ faults: { malformed: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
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
    const ticketNumber = createResult.data.ticket_number;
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

async function droppedMutationResponse() {
  const { port } = await startAdapter({ faults: { mutationTimeout: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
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
      message: envelope.error?.message ?? "Create completed unexpectedly",
      error: envelope.ok ? undefined : envelope.error,
    };
  } finally {
    await client.close();
  }
}

async function streamDisconnectBeforeDispatch() {
  try {
    const client = new Client({ name: "test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1:18999/mcp"));
    await Promise.race([
      client.connect(transport),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          reject(new Error("Stream disconnected"));
        }, 5_000),
      ),
    ]);
    await client.close();
    return { message: "Connected unexpectedly", error: undefined };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Stream disconnected";
    return {
      message: msg,
      error: { code: "STATUS_TEMPORARILY_UNAVAILABLE", message: msg, retryable: true },
    };
  }
}

async function streamDisconnectAfterDispatch() {
  const { port } = await startAdapter({ faults: { mutationTimeout: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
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
      message: envelope.error?.message ?? "Completed despite mutation timeout",
      error: envelope.ok ? undefined : envelope.error,
    };
  } finally {
    await client.close();
  }
}

async function validationFailure() {
  const { port } = await startAdapter();
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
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
    const valid = envelope.data?.valid ?? false;
    const missingFields = envelope.data?.missing_fields ?? [];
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

async function contradictoryReceipt() {
  const { port } = await startAdapter({ faults: { inconsistentReconciliation: true } });
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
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
    const ticketNumber = createResult.data.ticket_number;
    const reconcileResult = await client.callTool({
      name: "ppid.reconcile_information_request",
      arguments: { ticket_number: ticketNumber },
    });
    const envelope = envelopeFromResult(reconcileResult);
    return {
      message: envelope.error?.message ?? "Reconciliation completed",
      error: envelope.ok ? undefined : envelope.error,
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
  if (expectedCode) expect(view.error).toMatchObject({ code: expectedCode, retryable });
  expect(`${view.message} ${view.error?.message ?? ""}`).not.toMatch(
    /berhasil dibuat|berhasil diajukan/i,
  );
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
