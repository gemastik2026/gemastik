import crypto from "node:crypto";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { resolve } from "node:path";
import { PpidClient } from "../../src/ppid/client.js";
import { createContractValidators } from "../../src/ppid/contracts.js";
import { createMockPpidFetch } from "./helpers/ppid-api.js";

const contracts = createContractValidators({
  mcpContractPath: resolve(__dirname, "../../../../../contracts/ppid-mcp-v2.json"),
  integrationContractPath: resolve(__dirname, "../../../contracts/ppid-integration-v1.json"),
});

const validDraft = {
  nama_lengkap: "Budi Santoso",
  nik: "1234567890123456",
  alamat: "Jl. Merdeka No. 1",
  pekerjaan: "Pegawai Swasta",
  no_telpon: "081234567890",
  email: "budi@example.com",
  rincian_informasi: "Data anggaran tahun 2024",
  tujuan_penggunaan: "Penelitian akademik",
  cara_memperoleh: "salinan" as const,
  cara_mendapatkan_salinan: "email" as const,
};

const validObjection = {
  nomor_permohonan: "001/PPID/VII/2026",
  nama_lengkap: "Budi Santoso",
  email: "budi@example.com",
  alamat: "Jl. Merdeka No. 1",
  no_telpon: "081234567890",
  jenis_keberatan: "Tidak ditanggapinya permintaan informasi" as const,
  alasan_keberatan: "Permintaan belum memperoleh tanggapan yang diperlukan.",
  kasus_posisi: "Permohonan telah diajukan dan belum menerima tindak lanjut.",
};

const TOKEN = "test-integration-token-with-at-least-32-chars";
const BASE_URL = "http://ppid-api:8000";

describe("PpidClient e2e vs mock PPID API", () => {
  let client: PpidClient;
  let mockFetch: ReturnType<typeof createMockPpidFetch>;

  beforeEach(() => {
    mockFetch = createMockPpidFetch(TOKEN);
    vi.stubGlobal("fetch", mockFetch);
    client = new PpidClient({ baseUrl: BASE_URL, token: TOKEN, contracts });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("validate", () => {
    it("passes with valid draft", async () => {
      const result = await client.validate(validDraft, new AbortController().signal);
      expect(result.valid).toBe(true);
      expect(result.missing_fields).toEqual([]);
    });

    it("rejects incomplete draft with contract validation error", async () => {
      const incomplete = { ...validDraft, nama_lengkap: "", nik: "" };
      await expect(client.validate(incomplete, new AbortController().signal)).rejects.toMatchObject(
        { code: "UPSTREAM_CONTRACT_INVALID", retryable: false },
      );
    });

    it("maps non-ok validate response to INVALID_INPUT", async () => {
      const badFetch = createMockPpidFetch("unused", async () => ({
        status: 422,
        body: { error: "validation failed" },
      }));
      vi.stubGlobal("fetch", badFetch);
      const brokenClient = new PpidClient({ baseUrl: BASE_URL, token: "unused", contracts });
      await expect(
        brokenClient.validate(validDraft, new AbortController().signal),
      ).rejects.toMatchObject({ code: "INVALID_INPUT", retryable: false });
    });
  });

  describe("create", () => {
    it("creates a request and returns ticket", async () => {
      const idempotencyKey = crypto.randomUUID();
      const result = await client.create(
        { ...validDraft, idempotency_key: idempotencyKey },
        new AbortController().signal,
      );
      expect(result.status).toBe("submitted");
      expect(result.ticket_number).toMatch(/^PPID-/);
    });

    it("duplicate replay returns duplicate status", async () => {
      const result = await client.create(
        { ...validDraft, idempotency_key: "dup-key" },
        new AbortController().signal,
      );
      expect(result.status).toBe("duplicate");
      expect(result.ticket_number).toBe("PPID-DUP-001");
    });

    it("conflict with different hash returns error", async () => {
      await expect(
        client.create(
          { ...validDraft, idempotency_key: "conflict-key" },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", retryable: false });
    });

    it("conflict mismatch returns error", async () => {
      await expect(
        client.create(
          { ...validDraft, idempotency_key: "conflict-mismatch-key" },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", retryable: false });
    });
  });

  describe("lookup", () => {
    it("lookup by ticket returns status", async () => {
      const result = await client.lookup(
        { ticket_number: "PPID-001" },
        new AbortController().signal,
      );
      expect(result.items).toHaveLength(1);
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(1);
      expect(result.items[0].ticket_number).toBe("PPID-001");
      expect(result.items[0].rincian_informasi).toBeDefined();
      expect(result.items[0].status).toBeDefined();
    });

    it("lookup by NIK returns a paginated status page", async () => {
      const result = await client.lookup({ nik: "1234567890123456" }, new AbortController().signal);
      expect(result.items).toHaveLength(1);
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(5);
      expect(result.total_items).toBe(1);
      expect(result.items[0].ticket_number).toBeDefined();
    });

    it("unknown ticket returns not found", async () => {
      await expect(
        client.lookup({ ticket_number: "UNKNOWN-TICKET" }, new AbortController().signal),
      ).rejects.toMatchObject({ code: "NOT_FOUND", retryable: false });
    });
  });

  describe("objections", () => {
    it("creates an objection through the PPID integration API", async () => {
      const result = await client.createObjection(
        { ...validObjection, idempotency_key: crypto.randomUUID() },
        new AbortController().signal,
      );
      expect(result).toEqual({
        status: "submitted",
        ticket_number: "002/KBR/VII/2026",
      });
    });

    it("returns the same objection ticket for an idempotent replay", async () => {
      const result = await client.createObjection(
        { ...validObjection, idempotency_key: "objection-dup-key" },
        new AbortController().signal,
      );
      expect(result).toEqual({
        status: "duplicate",
        ticket_number: "001/KBR/VII/2026",
      });
    });
  });

  describe("public information and statistics", () => {
    it("searches the completed public information archive", async () => {
      const result = await client.searchPublicInformation(
        { search: "anggaran", decision: "approved" },
        new AbortController().signal,
      );
      expect(result.total).toBe(1);
      expect(result.items[0].status).toBe("approved");
    });

    it("returns aggregate PPID service statistics", async () => {
      const result = await client.getServiceStatistics(new AbortController().signal);
      expect(result.information_requests.total).toBe(4);
      expect(result.objections.total).toBe(2);
    });
  });

  describe("reconcile", () => {
    it("reconciles a previously submitted idempotent request", async () => {
      const result = await client.reconcile(
        { idempotency_key: crypto.randomUUID() },
        new AbortController().signal,
      );
      expect(result).toHaveLength(1);
      expect(result[0].ticket_number).toBe("PPID-RECONCILE-001");
    });

    it("returns empty array for missing idempotency key", async () => {
      const result = await client.reconcile(
        { idempotency_key: "00000000-0000-0000-0000-000000000001" },
        new AbortController().signal,
      );
      expect(result).toEqual([]);
    });
  });

  describe("authentication", () => {
    it("returns auth error with wrong token", async () => {
      const badClient = new PpidClient({ baseUrl: BASE_URL, token: "wrong-token", contracts });
      await expect(
        badClient.validate(validDraft, new AbortController().signal),
      ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED", retryable: false });
    });
  });

  describe("temporary failure", () => {
    it("maps 503 to TEMPORARY_FAILURE on validate", async () => {
      const badFetch = createMockPpidFetch("unused", async () => ({
        status: 503,
        body: { error: "unavailable" },
      }));
      vi.stubGlobal("fetch", badFetch);
      const brokenClient = new PpidClient({ baseUrl: BASE_URL, token: "unused", contracts });
      await expect(
        brokenClient.validate(validDraft, new AbortController().signal),
      ).rejects.toMatchObject({ code: "TEMPORARY_FAILURE", retryable: true });
    });
  });

  describe("createWithDocuments", () => {
    it("submits request with KTP document via multipart", async () => {
      const pdfContent = Buffer.from("%PDF-1.4 test content for upload");
      const sha256 = crypto.createHash("sha256").update(pdfContent).digest("hex");

      const result = await client.createWithDocuments(
        {
          nama_lengkap: "Budi Santoso",
          nik: "1234567890123456",
          alamat: "Jl. Merdeka No. 1",
          pekerjaan: "Pegawai Swasta",
          no_telpon: "081234567890",
          email: "budi@example.com",
          rincian_informasi: "Data anggaran tahun 2024",
          tujuan_penggunaan: "Penelitian akademik",
          cara_memperoleh: "salinan",
          cara_mendapatkan_salinan: "email",
          idempotency_key: crypto.randomUUID(),
          ktp: {
            data: pdfContent.toString("base64"),
            sha256,
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
        new AbortController().signal,
      );

      expect(result.status).toBe("submitted");
      expect(result.ticket_number).toMatch(/^PPID-/);
    });

    it("rejects when SHA-256 hash does not match content", async () => {
      const pdfContent = Buffer.from("%PDF-1.4 test content");
      const fakeSha = "0000000000000000000000000000000000000000000000000000000000000000";

      await expect(
        client.createWithDocuments(
          {
            nama_lengkap: "Budi Santoso",
            nik: "1234567890123456",
            alamat: "Jl. Merdeka No. 1",
            pekerjaan: "Pegawai Swasta",
            no_telpon: "081234567890",
            email: "budi@example.com",
            rincian_informasi: "Data anggaran tahun 2024",
            tujuan_penggunaan: "Penelitian akademik",
            cara_memperoleh: "salinan",
            cara_mendapatkan_salinan: "email",
            idempotency_key: crypto.randomUUID(),
            ktp: {
              data: pdfContent.toString("base64"),
              sha256: fakeSha,
              filename: "ktp.pdf",
              mime_type: "application/pdf",
            },
          },
          new AbortController().signal,
        ),
      ).rejects.toThrow("SHA-256 mismatch");
    });
  });

  describe("ready", () => {
    it("returns true when upstream is healthy", async () => {
      const ready = await client.ready(new AbortController().signal);
      expect(ready).toBe(true);
    });

    it("returns false when upstream is unhealthy", async () => {
      const badFetch = async () => {
        throw new Error("connection refused");
      };
      vi.stubGlobal("fetch", badFetch);
      const brokenClient = new PpidClient({ baseUrl: BASE_URL, token: TOKEN });
      const ready = await brokenClient.ready(new AbortController().signal);
      expect(ready).toBe(false);
    });
  });
});
