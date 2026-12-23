import crypto from "node:crypto";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { resolve } from "node:path";
import {
  PpidClient,
  type InformationRequestDraft,
  type ObjectionDraft,
  type SafeStatus,
} from "../../src/ppid/client.js";
import { PpidError } from "../../src/ppid/errors.js";
import { createContractValidators } from "../../src/ppid/contracts.js";
import { assertSafeOutput, projectSafeStatus } from "../../src/ppid/projection.js";

const contracts = createContractValidators({
  integrationContractPath: resolve(__dirname, "../../../contracts/ppid-integration-v1.json"),
});

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetch(status: number, body: unknown) {
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(jsonResponse(status, body)),
  );
}

function requireFormData(value: unknown): FormData {
  if (!(value instanceof FormData)) throw new Error("Body bukan FormData");
  return value;
}

const validDraft: InformationRequestDraft = {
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
};

const validObjection: ObjectionDraft = {
  nomor_permohonan: "001/PPID/VII/2026",
  nama_lengkap: "Budi Santoso",
  email: "budi@example.com",
  alamat: "Jl. Merdeka No. 1",
  no_telpon: "081234567890",
  jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
  alasan_keberatan: "Permintaan belum memperoleh tanggapan yang diperlukan.",
  kasus_posisi: "Permohonan telah diajukan dan belum menerima tindak lanjut.",
};

const informationStatus: SafeStatus = {
  record_type: "information_request",
  ticket_number: "PPID-001",
  parent_ticket_number: null,
  rincian_informasi: "data",
  objection_type: null,
  objection_reason: null,
  status: "pending",
  created_at: "2024-01-01T00:00:00Z",
  first_responded_at: null,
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
      contracts,
    });
    signal = new AbortController().signal;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("request headers", () => {
    it("sends bearer token in Authorization header", async () => {
      let capturedHeaders: Headers | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
          capturedHeaders = new Headers(init?.headers);
          return Promise.resolve(jsonResponse(200, { valid: true, missing_fields: [] }));
        }),
      );

      await client.validate(validDraft, signal);
      const headers = requiredValue(capturedHeaders);
      expect(headers.get("Authorization")).toBe("Bearer test-token");
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Accept")).toBe("application/json");
    });

    it("sends default headers when optional extra headers are omitted", async () => {
      let capturedHeaders: Headers | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
          capturedHeaders = new Headers(init?.headers);
          return Promise.resolve(jsonResponse(200, { valid: true, missing_fields: [] }));
        }),
      );

      await client.validate(validDraft, signal);
      const headers = requiredValue(capturedHeaders);
      expect(headers.get("Authorization")).toBe("Bearer test-token");
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Accept")).toBe("application/json");
      expect(headers.get("Idempotency-Key")).toBeNull();
    });
  });

  describe("POST paths", () => {
    it("validate uses /integration/v1/information-requests/validate", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(jsonResponse(200, { valid: true, missing_fields: [] }));
        }),
      );

      await client.validate(validDraft, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests/validate");
    });

    it("create uses /integration/v1/information-requests", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(
            jsonResponse(200, { status: "submitted", ticket_number: "PPID-001" }),
          );
        }),
      );

      await client.create(
        { ...validDraft, idempotency_key: "00000000-0000-4000-8000-000000000002" },
        signal,
      );
      expect(capturedUrl).toContain("/integration/v1/information-requests");
    });

    it("create objection uses /integration/v1/objections", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(
            jsonResponse(200, { status: "submitted", ticket_number: "001/KBR/VII/2026" }),
          );
        }),
      );

      await client.createObjection(
        {
          ...validObjection,
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
        signal,
      );
      expect(capturedUrl).toContain("/integration/v1/objections");
    });

    it("validate objection uses /integration/v1/objections/validate", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(jsonResponse(200, { valid: true, missing_fields: [] }));
        }),
      );

      await client.validateObjection(validObjection, signal);
      expect(capturedUrl).toContain("/integration/v1/objections/validate");
    });

    it("lookup uses /integration/v1/information-requests/lookup", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(
            jsonResponse(200, {
              items: [],
              server_now: "2024-01-01T00:00:00Z",
              page: 1,
              page_size: 1,
              total_items: 0,
              total_pages: 0,
            }),
          );
        }),
      );

      await client.lookup({ ticket_number: "PPID-001" }, signal);
      expect(capturedUrl).toContain("/integration/v1/information-requests/lookup");
    });

    it("reconcile uses /integration/v1/information-requests/reconcile", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(jsonResponse(200, informationStatus));
        }),
      );

      await client.reconcile({ idempotency_key: "00000000-0000-4000-8000-000000000002" }, signal);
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
      await expect(
        client.create(
          { ...validDraft, idempotency_key: "00000000-0000-4000-8000-000000000002" },
          signal,
        ),
      ).rejects.toMatchObject({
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

    it("maps 409 to IDEMPOTENCY_CONFLICT for create", async () => {
      vi.stubGlobal("fetch", mockFetch(409, { error: "conflict" }));
      await expect(
        client.create(
          { ...validDraft, idempotency_key: "00000000-0000-4000-8000-000000000002" },
          signal,
        ),
      ).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
        retryable: false,
      });
    });

    it("maps malformed success JSON to UPSTREAM_CONTRACT_INVALID", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL) =>
          Promise.resolve(new Response("{not-json", { status: 200 })),
        ),
      );
      await expect(client.validate(validDraft, signal)).rejects.toMatchObject({
        code: "UPSTREAM_CONTRACT_INVALID",
        retryable: false,
      });
    });
  });

  describe("createWithDocuments", () => {
    it("sends multipart with draft fields and files", async () => {
      let sentUrl: string | undefined;
      let sentHeaders: Headers | undefined;
      let sentBody: unknown;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          sentUrl = requestUrl(input);
          sentHeaders = new Headers(init?.headers);
          sentBody = init?.body;
          return Promise.resolve(
            jsonResponse(201, { status: "submitted", ticket_number: "PPID-001" }),
          );
        }),
      );

      const pdfContent = Buffer.from("%PDF-1.4 test content");
      const sha256 = crypto.createHash("sha256").update(pdfContent).digest("hex");

      const result = await client.createWithDocuments(
        {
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
            data: pdfContent.toString("base64"),
            sha256,
            filename: "ktp.pdf",
            mime_type: "application/pdf",
          },
        },
        signal,
      );

      const headers = requiredValue(sentHeaders);
      expect(sentUrl).toContain("/integration/v1/information-requests");
      expect(headers.get("Content-Type")).toBeNull();
      expect(sentBody).toBeInstanceOf(FormData);
      requireFormData(sentBody);
      expect(result.status).toBe("submitted");
    });

    it("rejects when SHA-256 mismatch", async () => {
      const pdfContent = Buffer.from("%PDF-1.4 test content");
      const wrongSha256 = "0000000000000000000000000000000000000000000000000000000000000000";

      await expect(
        client.createWithDocuments(
          {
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
              data: pdfContent.toString("base64"),
              sha256: wrongSha256,
              filename: "ktp.pdf",
              mime_type: "application/pdf",
            },
          },
          signal,
        ),
      ).rejects.toThrow("SHA-256 mismatch");
    });
  });

  describe("createObjectionWithDocuments", () => {
    it("sends both optional objection attachment slots as multipart", async () => {
      let sentBody: unknown;
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
          sentBody = init?.body;
          return Promise.resolve(
            jsonResponse(201, { status: "submitted", ticket_number: "001/KBR/VIII/2026" }),
          );
        }),
      );

      const pdfContent = Buffer.from("%PDF-1.4 objection attachment");
      const attachment = {
        data: pdfContent.toString("base64"),
        sha256: crypto.createHash("sha256").update(pdfContent).digest("hex"),
        filename: "lampiran.pdf",
        mime_type: "application/pdf",
      };

      await client.createObjectionWithDocuments(
        {
          ...validObjection,
          idempotency_key: "00000000-0000-4000-8000-000000000002",
          ktp: { ...attachment, filename: "ktp.pdf" },
          dokumen_pendukung: { ...attachment, filename: "pendukung.pdf" },
        },
        signal,
      );

      expect(sentBody).toBeInstanceOf(FormData);
      const body = requireFormData(sentBody);
      expect(body.get("draft")).toBeTypeOf("string");
      expect(body.get("ktp")).toBeInstanceOf(File);
      expect(body.get("dokumen_pendukung")).toBeInstanceOf(File);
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
      const result = await client.create(
        { ...validDraft, idempotency_key: "00000000-0000-4000-8000-000000000002" },
        signal,
      );
      expect(result.status).toBe("submitted");
      expect(result.ticket_number).toBe("PPID-ABC123");
    });

    it("create objection returns creation output", async () => {
      vi.stubGlobal(
        "fetch",
        mockFetch(201, {
          status: "submitted",
          ticket_number: "001/KBR/VII/2026",
        }),
      );
      const result = await client.createObjection(
        {
          ...validObjection,
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
        signal,
      );
      expect(result).toEqual({
        status: "submitted",
        ticket_number: "001/KBR/VII/2026",
      });
    });

    it("lookup returns a paginated status page", async () => {
      vi.stubGlobal(
        "fetch",
        mockFetch(200, {
          items: [informationStatus],
          server_now: "2024-01-01T00:10:00Z",
          page: 1,
          page_size: 1,
          total_items: 1,
          total_pages: 1,
        }),
      );
      const result = await client.lookup({ ticket_number: "PPID-001" }, signal);
      expect(result.items).toHaveLength(1);
      expect(requiredValue(result.items[0]).ticket_number).toBe("PPID-001");
    });

    it("reconcile wraps the API status object in the MCP status list", async () => {
      vi.stubGlobal("fetch", mockFetch(200, informationStatus));
      const result = await client.reconcile(
        {
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
        signal,
      );
      expect(result).toEqual([informationStatus]);
    });
  });

  describe("retry behavior", () => {
    it("retries one read once after a 503", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("{}", { status: 503 }))
        .mockResolvedValueOnce(jsonResponse(200, { valid: true, missing_fields: [] }));
      vi.stubGlobal("fetch", fetchMock);

      await expect(client.validate(validDraft, signal)).resolves.toEqual({
        valid: true,
        missing_fields: [],
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("never retries a dispatched mutation timeout", async () => {
      const fetchMock = vi.fn().mockRejectedValueOnce(new DOMException("timed out", "AbortError"));
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        client.create(
          {
            ...validDraft,
            idempotency_key: "00000000-0000-4000-8000-000000000002",
          },
          signal,
        ),
      ).rejects.toMatchObject({ code: "MUTATION_RESULT_UNKNOWN", retryable: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("reconcile semantics", () => {
    it("returns empty array for 404 on reconcile", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL) => Promise.resolve(new Response("{}", { status: 404 }))),
      );
      const result = await client.reconcile(
        {
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
        signal,
      );
      expect(result).toEqual([]);
    });

    it("throws RECONCILIATION_INCONSISTENT for 409 on reconcile", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL) => Promise.resolve(new Response("{}", { status: 409 }))),
      );
      await expect(
        client.reconcile(
          {
            idempotency_key: "00000000-0000-4000-8000-000000000002",
          },
          signal,
        ),
      ).rejects.toMatchObject({ code: "RECONCILIATION_INCONSISTENT", retryable: false });
    });
  });

  describe("ready", () => {
    it("returns true when health endpoint is ok", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: RequestInfo | URL) => Promise.resolve(new Response(null, { status: 200 }))),
      );
      const result = await client.ready(signal);
      expect(result).toBe(true);
    });

    it("returns false when health endpoint fails", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
      const result = await client.ready(signal);
      expect(result).toBe(false);
    });

    it("calls /api/health without integration paths or query params", async () => {
      let capturedUrl: string | undefined;
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          capturedUrl = requestUrl(input);
          return Promise.resolve(new Response(null, { status: 200 }));
        }),
      );
      await client.ready(signal);
      expect(capturedUrl).not.toContain("/integration/");
      expect(capturedUrl).not.toContain("?");
    });
  });

  describe("assertSafeOutput", () => {
    it("rejects objects containing nik field", () => {
      expect(() => {
        assertSafeOutput({ nik: "1234567890123456" });
      }).toThrow("nik");
    });

    it("rejects objects containing token field", () => {
      expect(() => {
        assertSafeOutput({ token: "secret" });
      }).toThrow("token");
    });

    it("rejects objects containing authorization field", () => {
      expect(() => {
        assertSafeOutput({ authorization: "Bearer abc" });
      }).toThrow("authorization");
    });

    it("rejects objects nested in arrays containing forbidden fields", () => {
      expect(() => {
        assertSafeOutput({
          items: [{ nama_lengkap: "Budi", nik: "1234567890123456" }],
        });
      }).toThrow("nik");
    });

    it("does not expose the forbidden field value in the error message", () => {
      expect(() => {
        assertSafeOutput({ nik: "this-is-sensitive" });
      }).not.toThrow(/this-is-sensitive/);
    });

    it("accepts safe status objects", () => {
      expect(() => {
        assertSafeOutput({
          record_type: "information_request",
          ticket_number: "PPID-001",
          parent_ticket_number: null,
          rincian_informasi: "data",
          objection_type: null,
          objection_reason: null,
          status: "pending",
          created_at: "2024-01-01T00:00:00Z",
          first_responded_at: null,
          processed_at: null,
          admin_response: null,
          rejection_reason: null,
        });
      }).not.toThrow();
    });
  });

  describe("projectSafeStatus", () => {
    it("projects all safe fields", () => {
      const raw: SafeStatus & { nik: string; token: string } = {
        record_type: "information_request",
        ticket_number: "PPID-001",
        parent_ticket_number: null,
        rincian_informasi: "data",
        objection_type: null,
        objection_reason: null,
        status: "pending",
        created_at: "2024-01-01T00:00:00Z",
        first_responded_at: null,
        processed_at: null,
        admin_response: null,
        rejection_reason: null,
        nik: "should-not-appear",
        token: "should-not-appear",
      };
      const projected = projectSafeStatus(raw);
      expect(projected).not.toHaveProperty("nik");
      expect(projected).not.toHaveProperty("token");
      expect(projected.ticket_number).toBe("PPID-001");
    });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
