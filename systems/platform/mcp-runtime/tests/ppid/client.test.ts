import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { PpidClient } from "../../src/servers/ppid/client.js";
import { PpidError } from "../../src/servers/ppid/errors.js";

function mockFetch(status: number, body: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(body),
    json: async () => body,
  });
}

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

const informationStatus = {
  record_type: "information_request",
  ticket_number: "PPID-001",
  parent_ticket_number: null,
  rincian_informasi: "data",
  objection_type: null,
  objection_reason: null,
  status: "pending",
  created_at: "2024-01-01T00:00:00Z",
  processed_at: null,
  admin_response: null,
  rejection_reason: null,
};

describe("PpidClient", () => {
  let client: PpidClient;
  let signal: AbortSignal;

  beforeEach(() => {
    client = new PpidClient({
      baseUrl: "http://localhost:8000",
      token: "test-token",
    });
    signal = new AbortController().signal;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("request headers", () => {
    it("sends bearer token in Authorization header", async () => {
      let capturedHeaders: Headers | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((_url, init) => {
        capturedHeaders = new Headers(init?.headers);
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ valid: true, missing_fields: [] }),
          json: async () => ({ valid: true, missing_fields: [] }),
        });
      }));

      await client.validate(validDraft, signal);
      expect(capturedHeaders!.get("Authorization")).toBe("Bearer test-token");
      expect(capturedHeaders!.get("Content-Type")).toBe("application/json");
      expect(capturedHeaders!.get("Accept")).toBe("application/json");
    });
  });

  describe("POST paths", () => {
    it("validate uses /integration/v1/information-requests/validate", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ valid: true, missing_fields: [] }),
          json: async () => ({ valid: true, missing_fields: [] }),
        });
      }));

      await client.validate(validDraft, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests/validate");
    });

    it("create uses /integration/v1/information-requests", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ status: "submitted", ticket_number: "PPID-001" }),
          json: async () => ({ status: "submitted", ticket_number: "PPID-001" }),
        });
      }));

      await client.create({ ...validDraft, idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests");
    });

    it("create objection uses /integration/v1/objections", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ status: "submitted", ticket_number: "001/KBR/VII/2026" }),
        });
      }));

      await client.createObjection({
        ...validObjection,
        idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
      }, signal);
      expect(capturedUrl).toContain("/integration/v1/objections");
    });

    it("lookup uses /integration/v1/information-requests/lookup", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify([]),
          json: async () => [],
        });
      }));

      await client.lookup({ ticket_number: "PPID-001" }, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests/lookup");
    });

    it("search uses /integration/v1/public-information/search", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ items: [], total: 0, page: 1, page_size: 10, years: [] }),
        });
      }));

      await client.searchPublicInformation({}, signal);
      expect(capturedUrl).toContain("/integration/v1/public-information/search");
    });

    it("statistics uses /integration/v1/statistics", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({
            information_requests: { total: 0, pending: 0, approved: 0, rejected: 0 },
            objections: { total: 0, pending: 0, responded: 0 },
          }),
        });
      }));

      await client.getServiceStatistics(signal);
      expect(capturedUrl).toContain("/integration/v1/statistics");
    });

    it("reconcile uses /integration/v1/information-requests/reconcile", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal("fetch", vi.fn().mockImplementation((url) => {
        capturedUrl = url as string;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify(informationStatus),
        });
      }));

      await client.reconcile({ idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests/reconcile");
    });
  });

  describe("error mapping", () => {
    it("maps 401 to AUTHENTICATION_FAILED for validate", async () => {
      vi.stubGlobal("fetch", mockFetch(401, { error: "unauthorized" }));
      await expect(client.validate(validDraft, signal)).rejects.toThrow(PpidError);
      await expect(client.validate(validDraft, signal)).rejects.toMatchObject({
        code: "AUTHENTICATION_FAILED",
        retryable: false,
      });
    });

    it("maps 429 to RATE_LIMITED for create", async () => {
      vi.stubGlobal("fetch", mockFetch(429, { error: "too many requests" }));
      await expect(client.create({ ...validDraft, idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal)).rejects.toMatchObject({
        code: "RATE_LIMITED",
        retryable: true,
      });
    });

    it("maps 503 to TEMPORARY_FAILURE for lookup", async () => {
      vi.stubGlobal("fetch", mockFetch(503, { error: "unavailable" }));
      await expect(client.lookup({ ticket_number: "PPID-001" }, signal)).rejects.toMatchObject({
        code: "TEMPORARY_FAILURE",
        retryable: true,
      });
    });

    it("maps 404 to NOT_FOUND for lookup", async () => {
      vi.stubGlobal("fetch", mockFetch(404, { error: "not found" }));
      await expect(client.lookup({ ticket_number: "NONEXISTENT" }, signal)).rejects.toMatchObject({
        code: "NOT_FOUND",
        retryable: false,
      });
    });

    it("maps 404 to NOT_FOUND for reconcile", async () => {
      vi.stubGlobal("fetch", mockFetch(404, { error: "not found" }));
      await expect(client.reconcile({ idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal)).rejects.toMatchObject({
        code: "NOT_FOUND",
        retryable: false,
      });
    });

    it("maps 409 to IDEMPOTENCY_CONFLICT for create", async () => {
      vi.stubGlobal("fetch", mockFetch(409, { error: "conflict" }));
      await expect(client.create({ ...validDraft, idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal)).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
        retryable: false,
      });
    });

    it("maps malformed success JSON to UPSTREAM_CONTRACT_INVALID", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => "{not-json",
      }));
      await expect(client.validate(validDraft, signal)).rejects.toMatchObject({
        code: "UPSTREAM_CONTRACT_INVALID",
        retryable: false,
      });
    });
  });

  describe("successful responses", () => {
    it("validate returns validation output", async () => {
      vi.stubGlobal("fetch", mockFetch(200, { valid: true, missing_fields: [] }));
      const result = await client.validate(validDraft, signal);
      expect(result).toEqual({ valid: true, missing_fields: [] });
    });

    it("create returns creation output", async () => {
      vi.stubGlobal("fetch", mockFetch(200, { status: "submitted", ticket_number: "PPID-ABC123" }));
      const result = await client.create({ ...validDraft, idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal);
      expect(result.status).toBe("submitted");
      expect(result.ticket_number).toBe("PPID-ABC123");
    });

    it("create objection returns creation output", async () => {
      vi.stubGlobal("fetch", mockFetch(201, {
        status: "submitted",
        ticket_number: "001/KBR/VII/2026",
      }));
      const result = await client.createObjection({
        ...validObjection,
        idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
      }, signal);
      expect(result).toEqual({
        status: "submitted",
        ticket_number: "001/KBR/VII/2026",
      });
    });

    it("lookup returns status array", async () => {
      vi.stubGlobal("fetch", mockFetch(200, [informationStatus]));
      const result = await client.lookup({ ticket_number: "PPID-001" }, signal);
      expect(result).toHaveLength(1);
      expect(result[0].ticket_number).toBe("PPID-001");
    });

    it("reconcile wraps the API status object in the MCP status list", async () => {
      vi.stubGlobal("fetch", mockFetch(200, informationStatus));
      const result = await client.reconcile({
        idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
      }, signal);
      expect(result).toEqual([informationStatus]);
    });

    it("returns public information search results", async () => {
      const output = {
        items: [],
        total: 0,
        page: 1,
        page_size: 10,
        years: [2026],
      };
      vi.stubGlobal("fetch", mockFetch(200, output));
      await expect(client.searchPublicInformation({}, signal)).resolves.toEqual(output);
    });

    it("returns service statistics", async () => {
      const output = {
        information_requests: { total: 4, pending: 1, approved: 2, rejected: 1 },
        objections: { total: 2, pending: 1, responded: 1 },
      };
      vi.stubGlobal("fetch", mockFetch(200, output));
      await expect(client.getServiceStatistics(signal)).resolves.toEqual(output);
    });
  });

  describe("ready", () => {
    it("returns true when health endpoint is ok", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
      const result = await client.ready(signal);
      expect(result).toBe(true);
    });

    it("returns false when health endpoint fails", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
      const result = await client.ready(signal);
      expect(result).toBe(false);
    });
  });
});
