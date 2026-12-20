import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

import { createPpidServer } from "./server.js";

import {
  createEnvelopeSchema,
  lookupStatusEnvelopeSchema,
  reconcileEnvelopeSchema,
  validateEnvelopeSchema,
  type PpidToolEnvelope,
} from "./contracts.js";

const directories: string[] = [];
const closeables: Array<{ close(): Promise<void> }> = [];

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function startAdapter() {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-adapter-v2-"));
  directories.push(directory);
  const adapter = createPpidServer({
    dataFile: path.join(directory, "applications.json"),
    allowedOrigins: new Set(["https://platform.example.test"]),
  });
  const httpServer = await adapter.listen(0);
  closeables.push(adapter);
  return { adapter, port: listeningPort(httpServer) };
}

afterEach(async () => {
  await Promise.all(closeables.splice(0).map((a) => a.close()));
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const toolResultSchema = z.object({
  content: z.array(z.object({ text: z.string() })),
});

function envelopeFromResult(result: unknown): unknown {
  const content = toolResultSchema.parse(result).content;
  const first = content[0];
  if (!first) throw new Error("Konten hasil kosong");
  return z.unknown().parse(JSON.parse(first.text));
}

function requireOk<T>(envelope: PpidToolEnvelope<T>): T {
  if (!envelope.ok) throw new Error("Envelope bukan ok");
  return envelope.data;
}

function requireError<T>(envelope: PpidToolEnvelope<T>): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (envelope.ok) throw new Error("Envelope bukan error");
  return envelope.error;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

const validDraft = {
  nama_lengkap: "Rina Pratama",
  nik: "1234567890123456",
  alamat: "Jl. Sudirman No. 123",
  pekerjaan: "PNS",
  no_telpon: "081234567890",
  email: "rina@example.test",
  rincian_informasi: "Data anggaran desa tahun 2024",
  tujuan_penggunaan: "Pengawasan publik",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};

const draftWithMissing = {
  nama_lengkap: "",
  nik: "",
  alamat: "Jl. Test No. 1",
  pekerjaan: "",
  no_telpon: "",
  email: "",
  rincian_informasi: "",
  tujuan_penggunaan: "",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};

describe("PPID contract-compatible MCP adapter (v2)", () => {
  it("exposes 4 contract tools matching the manifest exactly", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-contract-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      const ppidTools = toolNames.filter((name) => name.startsWith("ppid."));
      expect(ppidTools).toEqual([
        "ppid.create_information_request",
        "ppid.lookup_status",
        "ppid.reconcile_information_request",
        "ppid.validate_information_request",
      ]);
    } finally {
      await client.close();
    }
  });

  it("ppid.approve_information_request returns not-found", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-contract-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      await expect(
        client.callTool({
          name: "ppid.approve_information_request",
          arguments: { ticket_number: "PPID-001", admin_response: "Approved" },
        }),
      ).rejects.toMatchObject({ code: -32602 });
    } finally {
      await client.close();
    }
  });

  it("ppid.validate_information_request returns envelope matching validateEnvelopeSchema", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const result = await client.callTool({
        name: "ppid.validate_information_request",
        arguments: validDraft,
      });
      const envelope = validateEnvelopeSchema.parse(envelopeFromResult(result));
      expect(envelope.ok).toBe(true);
      const data = requireOk(envelope);
      expect(data.valid).toBe(true);
      expect(data.missing_fields).toEqual([]);

      const resultMissing = await client.callTool({
        name: "ppid.validate_information_request",
        arguments: draftWithMissing,
      });
      const envelopeMissing = validateEnvelopeSchema.parse(envelopeFromResult(resultMissing));
      expect(envelopeMissing.ok).toBe(true);
      const missingData = requireOk(envelopeMissing);
      expect(missingData.valid).toBe(false);
      expect([...missingData.missing_fields].sort()).toEqual(
        [
          "email",
          "nama_lengkap",
          "nik",
          "no_telpon",
          "pekerjaan",
          "rincian_informasi",
          "tujuan_penggunaan",
        ].sort(),
      );
    } finally {
      await client.close();
    }
  });

  it("ppid.create_information_request creates and returns envelope matching createEnvelopeSchema", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000094";
      const result = await client.callTool({
        name: "ppid.create_information_request",
        arguments: { ...validDraft, idempotency_key: idempotencyKey },
      });
      const envelope = createEnvelopeSchema.parse(envelopeFromResult(result));
      expect(envelope.ok).toBe(true);
      const data = requireOk(envelope);
      expect(data.status).toBe("submitted");
      expect(data.ticket_number).toMatch(/^PPID-/);
    } finally {
      await client.close();
    }
  });

  it("idempotency: same key and input returns duplicate", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000104";
      const first = requireOk(
        createEnvelopeSchema.parse(
          envelopeFromResult(
            await client.callTool({
              name: "ppid.create_information_request",
              arguments: { ...validDraft, idempotency_key: idempotencyKey },
            }),
          ),
        ),
      );
      expect(first.status).toBe("submitted");

      const second = requireOk(
        createEnvelopeSchema.parse(
          envelopeFromResult(
            await client.callTool({
              name: "ppid.create_information_request",
              arguments: { ...validDraft, idempotency_key: idempotencyKey },
            }),
          ),
        ),
      );
      expect(second.status).toBe("duplicate");
      expect(second.ticket_number).toBe(first.ticket_number);
    } finally {
      await client.close();
    }
  });

  it("idempotency conflict: same key with different input returns error", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000105";
      await client.callTool({
        name: "ppid.create_information_request",
        arguments: { ...validDraft, idempotency_key: idempotencyKey },
      });

      const conflict = await client.callTool({
        name: "ppid.create_information_request",
        arguments: {
          ...validDraft,
          rincian_informasi: "Different data",
          idempotency_key: idempotencyKey,
        },
      });
      const envelope = createEnvelopeSchema.parse(envelopeFromResult(conflict));
      expect(envelope.ok).toBe(false);
      const error = requireError(envelope);
      expect(error.code).toBe("IDEMPOTENCY_CONFLICT");
    } finally {
      await client.close();
    }
  });

  it("ppid.lookup_status by ticket_number returns envelope matching lookupStatusEnvelopeSchema", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000083";
      const createResult = requireOk(
        createEnvelopeSchema.parse(
          envelopeFromResult(
            await client.callTool({
              name: "ppid.create_information_request",
              arguments: { ...validDraft, idempotency_key: idempotencyKey },
            }),
          ),
        ),
      );
      const ticketNumber = createResult.ticket_number;

      const lookupResult = await client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: ticketNumber },
      });
      const envelope = lookupStatusEnvelopeSchema.parse(envelopeFromResult(lookupResult));
      expect(envelope.ok).toBe(true);
      const data = requireOk(envelope);
      expect(data.page).toBe(1);
      expect(data.page_size).toBe(1);
      expect(data.total_items).toBe(1);
      expect(data.total_pages).toBe(1);
      expect(data.items.length).toBe(1);
      expect(requiredValue(data.items[0]).ticket_number).toBe(ticketNumber);
      expect(requiredValue(data.items[0]).rincian_informasi).toBe(validDraft.rincian_informasi);

      const notFound = lookupStatusEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.lookup_status",
            arguments: { ticket_number: "NONEXISTENT" },
          }),
        ),
      );
      expect(notFound.ok).toBe(true);
      const notFoundData = requireOk(notFound);
      expect(notFoundData).toMatchObject({
        items: [],
        page: 1,
        page_size: 1,
        total_items: 0,
        total_pages: 0,
      });
    } finally {
      await client.close();
    }
  });

  it("ppid.reconcile_information_request returns envelope matching reconcileEnvelopeSchema", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000106";
      const createResult = requireOk(
        createEnvelopeSchema.parse(
          envelopeFromResult(
            await client.callTool({
              name: "ppid.create_information_request",
              arguments: { ...validDraft, idempotency_key: idempotencyKey },
            }),
          ),
        ),
      );
      const ticketNumber = createResult.ticket_number;

      const reconcileResult = await client.callTool({
        name: "ppid.reconcile_information_request",
        arguments: { ticket_number: ticketNumber },
      });
      const envelope = reconcileEnvelopeSchema.parse(envelopeFromResult(reconcileResult));
      expect(envelope.ok).toBe(true);
      const data = requireOk(envelope);
      expect(Array.isArray(data)).toBe(true);
      expect(requiredValue(data[0]).ticket_number).toBe(ticketNumber);

      const notFound = reconcileEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.reconcile_information_request",
            arguments: { ticket_number: "NONEXISTENT" },
          }),
        ),
      );
      expect(notFound.ok).toBe(true);
      const notFoundData = requireOk(notFound);
      expect(notFoundData).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it("all responses can be parsed by Zod schemas from contracts.ts", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000093";
      const createEnv = createEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.create_information_request",
            arguments: { ...validDraft, idempotency_key: idempotencyKey },
          }),
        ),
      );
      const createData = requireOk(createEnv);
      validateEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.validate_information_request",
            arguments: validDraft,
          }),
        ),
      );
      lookupStatusEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.lookup_status",
            arguments: { ticket_number: createData.ticket_number },
          }),
        ),
      );
      reconcileEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.reconcile_information_request",
            arguments: { ticket_number: createData.ticket_number },
          }),
        ),
      );
    } finally {
      await client.close();
    }
  });

  it("rejects an unapproved browser Origin before MCP handling", async () => {
    const { port } = await startAdapter();

    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });

    expect(response.status).toBe(403);
  });

  it("NIK is never in response", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-v2-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);

      const idempotencyKey = "00000000-0000-4000-8000-000000000101";
      await client.callTool({
        name: "ppid.create_information_request",
        arguments: { ...validDraft, idempotency_key: idempotencyKey },
      });

      const createResult = createEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.create_information_request",
            arguments: { ...validDraft, idempotency_key: idempotencyKey },
          }),
        ),
      );
      expect(JSON.stringify(createResult)).not.toContain("nik");
      expect(JSON.stringify(createResult)).not.toContain("1234567890123456");
      const createData = requireOk(createResult);

      const lookupResult = lookupStatusEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.lookup_status",
            arguments: { ticket_number: createData.ticket_number },
          }),
        ),
      );
      expect(JSON.stringify(lookupResult)).not.toContain("nik");

      const reconcileResult = reconcileEnvelopeSchema.parse(
        envelopeFromResult(
          await client.callTool({
            name: "ppid.reconcile_information_request",
            arguments: { ticket_number: createData.ticket_number },
          }),
        ),
      );
      expect(JSON.stringify(reconcileResult)).not.toContain("nik");
    } finally {
      await client.close();
    }
  });
});
