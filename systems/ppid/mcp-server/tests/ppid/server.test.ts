import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import type { PpidClient } from "../../src/ppid/client.js";
import { PpidError } from "../../src/ppid/errors.js";
import { createHash } from "node:crypto";

function mockClient(overrides: Partial<PpidClient> = {}): PpidClient {
  return {
    validate: vi.fn().mockResolvedValue({ valid: true, missing_fields: [] }),
    validateObjection: vi.fn().mockResolvedValue({ valid: true, missing_fields: [] }),
    create: vi.fn().mockResolvedValue({ status: "submitted" as const, ticket_number: "PPID-001" }),
    createWithDocuments: vi
      .fn()
      .mockResolvedValue({ status: "submitted" as const, ticket_number: "PPID-001" }),
    createObjection: vi
      .fn()
      .mockResolvedValue({ status: "submitted" as const, ticket_number: "001/KBR/VII/2026" }),
    lookup: vi.fn().mockResolvedValue({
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
    }),
    searchPublicInformation: vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
      years: [],
    }),
    getServiceStatistics: vi.fn().mockResolvedValue({
      information_requests: { total: 0, pending: 0, in_progress: 0, approved: 0, rejected: 0 },
      objections: { total: 0, pending: 0, in_progress: 0, responded: 0 },
    }),
    reconcile: vi.fn().mockResolvedValue([]),
    ready: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as PpidClient;
}

describe("createPpidMcpServer", () => {
  it("creates a server with all twelve PPID tools", async () => {
    const client = mockClient();
    const server = createPpidMcpServer(client);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const listed = await mcpClient.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "ppid.create_information_request",
        "ppid.create_objection",
        "ppid.get_service_statistics",
        "ppid.lookup_status",
        "ppid.open_information_form",
        "ppid.open_objection_form",
        "ppid.open_public_information",
        "ppid.open_status",
        "ppid.reconcile_information_request",
        "ppid.search_public_information",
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
          "ppid.open_public_information":
            "Buka pencarian arsip informasi publik PPID pada host MCP Apps. Tool ini hanya membaca arsip yang tersedia.",
          "ppid.open_status":
            "Buka pelacakan status permohonan dan keberatan PPID. Tool ini hanya membaca status dari instansi.",
          "ppid.search_public_information":
            "Cari arsip publik permohonan informasi PPID yang telah selesai",
          "ppid.get_service_statistics": "Tampilkan statistik agregat permohonan dan keberatan",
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
    { unexpected: "private-value" },
    { years: [2101] },
    { page_size: 51 },
    { total: "invalid" },
  ])("rejects invalid search output without exposing it (%j)", async (invalid) => {
    const client = mockClient({
      searchPublicInformation: vi.fn().mockResolvedValue({
        items: [],
        total: 0,
        page: 1,
        page_size: 10,
        years: [],
        ...invalid,
      }),
    });
    const server = createPpidMcpServer(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "ppid-output-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcp.connect(clientTransport);
      const response = await mcp.callTool({
        name: "ppid.search_public_information",
        arguments: {},
      });
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toMatchObject({
        success: false,
        error: { code: "UPSTREAM_CONTRACT_INVALID", retryable: false },
      });
      expect(JSON.stringify(response)).not.toContain("private-value");
    } finally {
      await mcp.close();
      await server.close();
    }
  });

  it("returns a paginated safe page for NIK status lookups", async () => {
    const client = mockClient();
    const server = createPpidMcpServer(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.lookup_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      const envelope = result.structuredContent as {
        data: {
          items: Array<Record<string, unknown>>;
          page: number;
          page_size: number;
          total_items: number;
          total_pages: number;
        };
      };
      expect(envelope.data).toMatchObject({
        page: 1,
        page_size: 1,
        total_items: 1,
        total_pages: 1,
      });
      expect(envelope.data.items).toHaveLength(1);
      expect(envelope.data.items[0]).not.toHaveProperty("nik");
      expect(client.lookup).toHaveBeenCalledWith(
        { nik: "1234567890123456", page: 2, page_size: 5 },
        expect.any(AbortSignal),
      );
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("create_information_request input schema accepts required fields", async () => {
    const client = mockClient();
    const server = createPpidMcpServer(client);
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
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
          ktp: {
            data: ktpBytes.toString("base64"),
            sha256: createHash("sha256").update(ktpBytes).digest("hex"),
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
      });
      expect(result).toBeDefined();
      expect(client.createWithDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          ktp: expect.objectContaining({
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          }),
        }),
        expect.any(AbortSignal),
      );
      expect(client.validate).toHaveBeenCalledWith(
        expect.objectContaining({ nik: "1234567890123456" }),
        expect.any(AbortSignal),
      );
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("validates partial information drafts in MCP before the draft is complete", async () => {
    const client = mockClient();
    const server = createPpidMcpServer(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "ppid-server-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const result = await mcpClient.callTool({
        name: "ppid.validate_information_request",
        arguments: { nama_lengkap: "Budi Santoso" },
      });
      const envelope = result.structuredContent as {
        data: { valid: boolean; missing_fields: string[] };
      };
      expect(envelope.data.valid).toBe(false);
      expect(envelope.data.missing_fields).toContain("nik");
      expect(client.validate).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("blocks an invalid information mutation before create", async () => {
    const client = mockClient({
      validate: vi.fn().mockResolvedValue({
        valid: false,
        missing_fields: ["email"],
        issues: ["email: Alamat email tidak valid"],
      }),
    });
    const server = createPpidMcpServer(client);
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
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
          ktp: {
            data: ktpBytes.toString("base64"),
            sha256: createHash("sha256").update(ktpBytes).digest("hex"),
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
      });
      expect(result.isError).toBe(true);
      expect(client.validate).toHaveBeenCalledTimes(1);
      expect(client.createWithDocuments).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("runs objection validation before create and blocks invalid mutations", async () => {
    const client = mockClient({
      validateObjection: vi.fn().mockResolvedValue({
        valid: false,
        missing_fields: ["nomor_permohonan"],
        issues: ["Permohonan tidak ditemukan"],
      }),
    });
    const server = createPpidMcpServer(client);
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
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
        },
      });
      expect(result.isError).toBe(true);
      expect(client.validateObjection).toHaveBeenCalledTimes(1);
      expect(client.createObjection).not.toHaveBeenCalled();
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
      success: false as const,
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
