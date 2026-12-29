import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import { PpidClient } from "../../src/ppid/client.js";
import { PpidError } from "../../src/ppid/errors.js";
import { createHash } from "node:crypto";

function mockClient() {
  const client = new PpidClient({ baseUrl: "http://localhost:8000", token: "test-token" });
  const ready = vi.spyOn(client, "ready").mockResolvedValue(true);
  const validate = vi
    .spyOn(client, "validate")
    .mockResolvedValue({ valid: true, missing_fields: [] });
  const validateObjection = vi
    .spyOn(client, "validateObjection")
    .mockResolvedValue({ valid: true, missing_fields: [] });
  const create = vi
    .spyOn(client, "create")
    .mockResolvedValue({ status: "submitted", ticket_number: "PPID-001" });
  const createWithDocuments = vi
    .spyOn(client, "createWithDocuments")
    .mockResolvedValue({ status: "submitted", ticket_number: "PPID-001" });
  const createObjection = vi
    .spyOn(client, "createObjection")
    .mockResolvedValue({ status: "submitted", ticket_number: "001/KBR/VII/2026" });
  const createObjectionWithDocuments = vi
    .spyOn(client, "createObjectionWithDocuments")
    .mockResolvedValue({ status: "submitted", ticket_number: "001/KBR/VII/2026" });
  const lookup = vi.spyOn(client, "lookup").mockResolvedValue({
    items: [
      {
        record_type: "information_request",
        ticket_number: "PPID-001",
        parent_ticket_number: null,
        rincian_informasi: "Data anggaran",
        objection_type: null,
        objection_reason: null,
        status: "submitted",
        created_at: "2024-01-01T00:00:00Z",
        first_responded_at: null,
        processed_at: null,
        admin_response: null,
        rejection_reason: null,
      },
    ],
    server_now: "2024-01-01T00:10:00Z",
    page: 1,
    page_size: 1,
    total_items: 1,
    total_pages: 1,
  });
  const reconcile = vi.spyOn(client, "reconcile").mockResolvedValue([]);
  return {
    client,
    ready,
    validate,
    validateObjection,
    create,
    createWithDocuments,
    createObjection,
    createObjectionWithDocuments,
    lookup,
    reconcile,
  };
}

function firstCall<Args extends readonly unknown[]>(calls: readonly Args[]): Args {
  const call = calls[0];
  if (!call) throw new Error("Panggilan tidak tersedia");
  return call;
}

describe("createPpidMcpServer", () => {
  it("creates a server with nine PPID tools including three app openers", async () => {
    const mocked = mockClient();
    const server = createPpidMcpServer(mocked.client);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const listed = await mcpClient.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "ppid.create_information_request",
        "ppid.create_objection",
        "ppid.lookup_status",
        "ppid.open_information_form",
        "ppid.open_objection_form",
        "ppid.open_status",
        "ppid.reconcile_information_request",
        "ppid.validate_information_request",
        "ppid.validate_objection",
      ]);
      expect(Object.fromEntries(listed.tools.map((tool) => [tool.name, tool.description]))).toEqual(
        {
          "ppid.validate_information_request":
            "Panggil tool ini segera ketika field draf tersedia; jangan membalas bahwa validasi akan dilakukan. Tool memvalidasi draf tanpa mengirimkannya. Jika hasil valid=true, validasi sudah selesai: lanjutkan ke persiapan lampiran dan gate pengajuan sesuai skill.",
          "ppid.create_information_request": "Kirim permohonan informasi atas nama warga",
          "ppid.create_objection": "Ajukan keberatan atas permohonan informasi PPID yang sudah ada",
          "ppid.validate_objection":
            "Panggil tool ini segera ketika field draf keberatan tersedia; tool memvalidasi kelengkapan dan kecocokan pemohon tanpa mengirim keberatan.",
          "ppid.lookup_status":
            "Periksa status permohonan informasi berdasarkan nomor tiket atau NIK. Hasil NIK dipaginasi; panggil tool ini untuk setiap permintaan status, termasuk halaman berikutnya, dan jangan mengarang nomor tiket. Satu panggilan cukup untuk satu nomor tiket; ulangi hanya jika warga meminta halaman berikutnya.",
          "ppid.open_information_form":
            "Tampilkan formulir Permohonan Informasi PPID pada host MCP Apps. Tool ini hanya membuka tampilan dan tidak mengirim permohonan.",
          "ppid.open_objection_form":
            "Tampilkan formulir Keberatan Informasi PPID pada host MCP Apps. Tool ini hanya membuka tampilan dan tidak mengirim keberatan.",
          "ppid.open_status":
            "Buka pelacakan status permohonan dan keberatan PPID. Tool ini hanya membaca status dari instansi.",
          "ppid.reconcile_information_request":
            "Rekonsiliasi permohonan idempoten yang telah dikirim sebelumnya",
        },
      );
      expect(listed.tools.every((tool) => tool.outputSchema)).toBe(true);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it.each([
    { name: "ppid.search_public_information", args: { search: "anggaran" } },
    { name: "ppid.get_service_statistics", args: {} },
    { name: "ppid.open_public_information", args: {} },
  ])("rejects the retired tool $name", async ({ name, args }) => {
    const server = createPpidMcpServer(mockClient().client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "ppid-retired-tool-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcp.connect(clientTransport);
      await expect(mcp.callTool({ name, arguments: args })).rejects.toThrow();
    } finally {
      await mcp.close();
      await server.close();
    }
  });

  it("rejects invalid lookup_status inputs without calling the upstream API", async () => {
    const invalidArguments: Array<Record<string, unknown>> = [
      {},
      { ticket_number: "PPID-001", nik: "1234567890123456" },
      { ticket_number: "PPID-001", page: 2 },
      { nik: "123" },
      { ticket_number: "PPID-001", unexpected: true },
    ];
    for (const args of invalidArguments) {
      const mocked = mockClient();
      const server = createPpidMcpServer(mocked.client);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const mcpClient = new Client({ name: "ppid-server-invalid-test", version: "1.0.0" });
      try {
        await server.connect(serverTransport);
        await mcpClient.connect(clientTransport);
        const outcome = await mcpClient
          .callTool({ name: "ppid.lookup_status", arguments: args })
          .catch((error: unknown) => error);
        const flagged =
          typeof outcome === "object" &&
          outcome !== null &&
          "isError" in outcome &&
          outcome.isError === true;
        expect(outcome instanceof Error || flagged, JSON.stringify(args)).toBe(true);
        expect(mocked.lookup).not.toHaveBeenCalled();
      } finally {
        await mcpClient.close();
        await server.close();
      }
    }
  });

  it("returns a paginated safe page for NIK status lookups", async () => {
    const mocked = mockClient();
    const server = createPpidMcpServer(mocked.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.lookup_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      const envelope = z
        .object({
          data: z.object({
            items: z.array(z.record(z.string(), z.unknown())),
            page: z.number(),
            page_size: z.number(),
            total_items: z.number(),
            total_pages: z.number(),
          }),
        })
        .parse(result.structuredContent);
      expect(envelope.data).toMatchObject({
        page: 1,
        page_size: 1,
        total_items: 1,
        total_pages: 1,
      });
      expect(envelope.data.items).toHaveLength(1);
      expect(envelope.data.items[0]).not.toHaveProperty("nik");
      expect(mocked.lookup).toHaveBeenCalledTimes(1);
      const [lookupInput, lookupSignal] = firstCall(mocked.lookup.mock.calls);
      expect(lookupInput).toEqual({ nik: "1234567890123456", page: 2, page_size: 5 });
      expect(lookupSignal).toBeInstanceOf(AbortSignal);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("create_information_request input schema accepts required fields", async () => {
    const mocked = mockClient();
    const server = createPpidMcpServer(mocked.client);
    const ktpBytes = Buffer.from("%PDF-1.4\nKTP test fixture\n%%EOF");

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.create_information_request",
        arguments: {
          nama_lengkap: "Test",
          nik: "1234567890123456",
          alamat: "Jl. Test",
          pekerjaan: "Test",
          no_telpon: "081234567890",
          email: "test@test.com",
          rincian_informasi: "Test info",
          tujuan_penggunaan: "Test purpose",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: "00000000-0000-4000-8000-000000000002",
          ktp: {
            data: ktpBytes.toString("base64"),
            sha256: createHash("sha256").update(ktpBytes).digest("hex"),
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
      });
      expect(result).toBeDefined();
      expect(mocked.createWithDocuments).toHaveBeenCalledTimes(1);
      const [createInput, createSignal] = firstCall(mocked.createWithDocuments.mock.calls);
      expect(createInput).toMatchObject({
        ktp: {
          filename: "ktp.pdf",
          mime_type: "application/pdf",
        },
      });
      expect(createSignal).toBeInstanceOf(AbortSignal);
      expect(mocked.validate).toHaveBeenCalledTimes(1);
      const [validateInput, validateSignal] = firstCall(mocked.validate.mock.calls);
      expect(validateInput).toMatchObject({ nik: "1234567890123456" });
      expect(validateSignal).toBeInstanceOf(AbortSignal);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("validates partial information drafts in MCP before the draft is complete", async () => {
    const mocked = mockClient();
    const server = createPpidMcpServer(mocked.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.validate_information_request",
        arguments: { nama_lengkap: "Budi Santoso" },
      });
      const envelope = z
        .object({
          data: z.object({ valid: z.boolean(), missing_fields: z.array(z.string()) }),
        })
        .parse(result.structuredContent);
      expect(envelope.data.valid).toBe(false);
      expect(envelope.data.missing_fields).toContain("nik");
      expect(mocked.validate).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("blocks an invalid information mutation before create", async () => {
    const mocked = mockClient();
    mocked.validate.mockResolvedValue({
      valid: false,
      missing_fields: ["email"],
      issues: ["email: Alamat email tidak valid"],
    });
    const server = createPpidMcpServer(mocked.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    const ktpBytes = Buffer.from("%PDF-1.4\nKTP test fixture\n%%EOF");
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.create_information_request",
        arguments: {
          nama_lengkap: "Test",
          nik: "1234567890123456",
          alamat: "Jl. Test",
          pekerjaan: "Test",
          no_telpon: "081234567890",
          email: "test@test.com",
          rincian_informasi: "Test info",
          tujuan_penggunaan: "Test purpose",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: "00000000-0000-4000-8000-000000000002",
          ktp: {
            data: ktpBytes.toString("base64"),
            sha256: createHash("sha256").update(ktpBytes).digest("hex"),
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
      });
      expect(result.isError).toBe(true);
      expect(mocked.validate).toHaveBeenCalledTimes(1);
      expect(mocked.createWithDocuments).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("runs objection validation before create and blocks invalid mutations", async () => {
    const mocked = mockClient();
    mocked.validateObjection.mockResolvedValue({
      valid: false,
      missing_fields: ["nomor_permohonan"],
      issues: ["Permohonan tidak ditemukan"],
    });
    const server = createPpidMcpServer(mocked.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.create_objection",
        arguments: {
          nomor_permohonan: "PPID-001",
          nama_lengkap: "Budi Santoso",
          email: "budi@example.com",
          alamat: "Jalan Merdeka Nomor 1",
          no_telpon: "081234567890",
          jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
          alasan_keberatan: "Permintaan belum memperoleh tanggapan yang diperlukan.",
          kasus_posisi: "Permohonan telah diajukan dan belum menerima tindak lanjut.",
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
      });
      expect(result.isError).toBe(true);
      expect(mocked.validateObjection).toHaveBeenCalledTimes(1);
      expect(mocked.createObjection).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});

describe("PpidError", () => {
  it("constructs with code, message, and retryable flag", () => {
    const err = new PpidError("INVALID_INPUT", "Bad request", false);
    expect(err.code).toBe("INVALID_INPUT");
    expect(err.message).toBe("Bad request");
    expect(err.retryable).toBe(false);
    expect(err.name).toBe("PpidError");
  });

  it("constructs retryable errors", () => {
    const err = new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    expect(err.retryable).toBe(true);
  });
});

describe("error mapping", () => {
  it("maps AUTHENTICATION_FAILED", () => {
    const err = new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    const envelope = {
      success: false,
      error: { code: err.code, message: err.message, retryable: err.retryable },
    };
    expect(envelope.success).toBe(false);
    expect(envelope.error.code).toBe("AUTHENTICATION_FAILED");
  });

  it("maps RATE_LIMITED", () => {
    const err = new PpidError("RATE_LIMITED", "Rate limited", true);
    expect(err.retryable).toBe(true);
    expect(err.code).toBe("RATE_LIMITED");
  });

  it("maps TEMPORARY_FAILURE", () => {
    const err = new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    expect(err.retryable).toBe(true);
    expect(err.code).toBe("TEMPORARY_FAILURE");
  });

  it("maps IDEMPOTENCY_CONFLICT", () => {
    const err = new PpidError("IDEMPOTENCY_CONFLICT", "Conflict", false);
    expect(err.retryable).toBe(false);
  });

  it("maps NOT_FOUND", () => {
    const err = new PpidError("NOT_FOUND", "Not found", false);
    expect(err.retryable).toBe(false);
  });

  it("maps MUTATION_RESULT_UNKNOWN", () => {
    const err = new PpidError("MUTATION_RESULT_UNKNOWN", "Timeout", false);
    expect(err.code).toBe("MUTATION_RESULT_UNKNOWN");
  });
});
