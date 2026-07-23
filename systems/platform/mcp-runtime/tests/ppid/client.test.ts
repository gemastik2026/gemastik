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
    it("validate uses /api/integration/v1/information-requests/validate", async () => {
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
      expect(capturedUrl).toContain("/api/integration/v1/information-requests/validate");
    });

    it("create uses /api/integration/v1/information-requests", async () => {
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
      expect(capturedUrl).toContain("/api/integration/v1/information-requests");
    });

    it("lookup uses /api/integration/v1/information-requests/lookup", async () => {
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
      expect(capturedUrl).toContain("/api/integration/v1/information-requests/lookup");
    });

    it("reconcile uses /api/integration/v1/information-requests/reconcile", async () => {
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

      await client.reconcile({ idempotency_key: "123e4567-e89b-12d3-a456-426614174000" }, signal);
      expect(capturedUrl).toContain("/api/integration/v1/information-requests/reconcile");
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

    it("lookup returns status array", async () => {
      vi.stubGlobal("fetch", mockFetch(200, [{ ticket_number: "PPID-001", rincian_informasi: "data", status: "submitted", created_at: "2024-01-01T00:00:00Z", processed_at: null, admin_response: null, rejection_reason: null }]));
      const result = await client.lookup({ ticket_number: "PPID-001" }, signal);
      expect(result).toHaveLength(1);
      expect(result[0].ticket_number).toBe("PPID-001");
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
