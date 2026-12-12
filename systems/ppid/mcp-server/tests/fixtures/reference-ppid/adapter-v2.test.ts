import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createPpidServer } from "./server.js";

import {
  createEnvelopeSchema,
  lookupStatusEnvelopeSchema,
  reconcileEnvelopeSchema,
  validateEnvelopeSchema,
} from "./contracts.js";

const directories: string[] = [];
const closeables: Array<{ close(): Promise<void> }> = [];

async function startAdapter() {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-adapter-v2-"));
  directories.push(directory);
  const adapter = createPpidServer({
    dataFile: path.join(directory, "applications.json"),
    allowedOrigins: new Set(["https://platform.example.test"]),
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
  return JSON.parse(content[0].text);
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
      // SDK 2.x rejects an unknown tool at the protocol layer instead of
      // returning an isError tool result.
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
      const envelope = envelopeFromResult(result);
      expect(() => validateEnvelopeSchema.parse(envelope)).not.toThrow();
      expect(envelope.ok).toBe(true);
      expect(envelope.data.valid).toBe(true);
      expect(envelope.data.missing_fields).toEqual([]);

      const resultMissing = await client.callTool({
        name: "ppid.validate_information_request",
        arguments: draftWithMissing,
      });
      const envelopeMissing = envelopeFromResult(resultMissing);
      expect(() => validateEnvelopeSchema.parse(envelopeMissing)).not.toThrow();
      expect(envelopeMissing.ok).toBe(true);
      expect(envelopeMissing.data.valid).toBe(false);
      expect(envelopeMissing.data.missing_fields.sort()).toEqual(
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

      const idempotencyKey = "a0a1d098-2b7b-4ddc-88d3-1a06a581fa2a";
      const result = await client.callTool({
        name: "ppid.create_information_request",
        arguments: { ...validDraft, idempotency_key: idempotencyKey },
      });
      const envelope = envelopeFromResult(result);
      expect(() => createEnvelopeSchema.parse(envelope)).not.toThrow();
      expect(envelope.ok).toBe(true);
      expect(envelope.data.status).toBe("submitted");
      expect(envelope.data.ticket_number).toMatch(/^PPID-/);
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

      const idempotencyKey = "b0b1c098-2b7b-4ddc-88d3-1a06a581fa2b";
      const first = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      expect(first.data.status).toBe("submitted");

      const second = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      expect(second.data.status).toBe("duplicate");
      expect(second.data.ticket_number).toBe(first.data.ticket_number);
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

      const idempotencyKey = "c0c1d098-2b7b-4ddc-88d3-1a06a581fa2c";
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
      const envelope = envelopeFromResult(conflict);
      expect(envelope.ok).toBe(false);
      expect(envelope.error.code).toBe("IDEMPOTENCY_CONFLICT");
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

      const idempotencyKey = "d0d1e098-2b7b-4ddc-88d3-1a06a581fa2d";
      const createResult = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      const ticketNumber = createResult.data.ticket_number;

      const lookupResult = await client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: ticketNumber },
      });
      const envelope = envelopeFromResult(lookupResult);
      expect(() => lookupStatusEnvelopeSchema.parse(envelope)).not.toThrow();
      expect(envelope.ok).toBe(true);
      expect(envelope.data.page).toBe(1);
      expect(envelope.data.page_size).toBe(1);
      expect(envelope.data.total_items).toBe(1);
      expect(envelope.data.total_pages).toBe(1);
      expect(envelope.data.items.length).toBe(1);
      expect(envelope.data.items[0].ticket_number).toBe(ticketNumber);
      expect(envelope.data.items[0].rincian_informasi).toBe(validDraft.rincian_informasi);

      const notFound = envelopeFromResult(
        await client.callTool({
          name: "ppid.lookup_status",
          arguments: { ticket_number: "NONEXISTENT" },
        }),
      );
      expect(notFound.ok).toBe(true);
      expect(notFound.data).toMatchObject({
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

      const idempotencyKey = "e0e1f098-2b7b-4ddc-88d3-1a06a581fa2e";
      const createResult = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      const ticketNumber = createResult.data.ticket_number;

      const reconcileResult = await client.callTool({
        name: "ppid.reconcile_information_request",
        arguments: { ticket_number: ticketNumber },
      });
      const envelope = envelopeFromResult(reconcileResult);
      expect(() => reconcileEnvelopeSchema.parse(envelope)).not.toThrow();
      expect(envelope.ok).toBe(true);
      expect(Array.isArray(envelope.data)).toBe(true);
      expect(envelope.data[0].ticket_number).toBe(ticketNumber);

      const notFound = envelopeFromResult(
        await client.callTool({
          name: "ppid.reconcile_information_request",
          arguments: { ticket_number: "NONEXISTENT" },
        }),
      );
      expect(notFound.ok).toBe(true);
      expect(notFound.data).toEqual([]);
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

      const idempotencyKey = "f0f1a098-2b7b-4ddc-88d3-1a06a581fa2f";
      const createEnv = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      expect(() => createEnvelopeSchema.parse(createEnv)).not.toThrow();

      const validateEnv = envelopeFromResult(
        await client.callTool({
          name: "ppid.validate_information_request",
          arguments: validDraft,
        }),
      );
      expect(() => validateEnvelopeSchema.parse(validateEnv)).not.toThrow();

      const lookupEnv = envelopeFromResult(
        await client.callTool({
          name: "ppid.lookup_status",
          arguments: { ticket_number: createEnv.data.ticket_number },
        }),
      );
      expect(() => lookupStatusEnvelopeSchema.parse(lookupEnv)).not.toThrow();

      const reconcileEnv = envelopeFromResult(
        await client.callTool({
          name: "ppid.reconcile_information_request",
          arguments: { ticket_number: createEnv.data.ticket_number },
        }),
      );
      expect(() => reconcileEnvelopeSchema.parse(reconcileEnv)).not.toThrow();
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

      const idempotencyKey = "a1b2c3d4-2b7b-4ddc-88d3-1a06a581fa2f";
      await client.callTool({
        name: "ppid.create_information_request",
        arguments: { ...validDraft, idempotency_key: idempotencyKey },
      });

      const createResult = envelopeFromResult(
        await client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...validDraft, idempotency_key: idempotencyKey },
        }),
      );
      expect(JSON.stringify(createResult)).not.toContain("nik");
      expect(JSON.stringify(createResult)).not.toContain("1234567890123456");

      const lookupResult = envelopeFromResult(
        await client.callTool({
          name: "ppid.lookup_status",
          arguments: { ticket_number: createResult.data.ticket_number },
        }),
      );
      expect(JSON.stringify(lookupResult)).not.toContain("nik");

      const reconcileResult = envelopeFromResult(
        await client.callTool({
          name: "ppid.reconcile_information_request",
          arguments: { ticket_number: createResult.data.ticket_number },
        }),
      );
      expect(JSON.stringify(reconcileResult)).not.toContain("nik");
    } finally {
      await client.close();
    }
  });
});
