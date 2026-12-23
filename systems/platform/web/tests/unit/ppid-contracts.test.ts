import { describe, expect, it } from "vitest";
import {
  lookupStatusInputSchema,
  permohonanInfoSchema,
  lookupStatusResultSchema,
  lookupStatusEnvelopeSchema,
  validateInformationRequestInputSchema,
  validateResultSchema,
  validateEnvelopeSchema,
  createInformationRequestInputSchema,
  createResultSchema,
  reconcileInputSchema,
  reconcileEnvelopeSchema,
  ppidToolEnvelope,
} from "@/lib/integrations/ppid/contracts";

const validDraft = {
  nama_lengkap: "Rina Pratama",
  nik: "3520011234567890",
  alamat: "Jl. Merdeka No. 1, Bojonegoro",
  pekerjaan: "Wiraswasta",
  no_telpon: "081234567890",
  email: "rina@example.test",
  rincian_informasi: "Data anggaran perbaikan jalan desa tahun 2025",
  tujuan_penggunaan: "Pengawasan publik atas penggunaan dana desa",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
} as const;

describe("ppidToolEnvelope", () => {
  it("parses ok envelope", () => {
    const schema = ppidToolEnvelope(createResultSchema);
    const result = schema.parse({
      ok: true,
      data: { status: "submitted", ticket_number: "001/PPID/VII/2026" },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.status).toBe("submitted");
    }
  });

  it("parses error envelope", () => {
    const schema = ppidToolEnvelope(createResultSchema);
    const result = schema.parse({
      ok: false,
      error: { code: "INVALID_INPUT", message: "Missing fields", retryable: false },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_INPUT");
      expect(result.error.retryable).toBe(false);
    }
  });

  it("rejects envelope with extra keys", () => {
    const schema = ppidToolEnvelope(createResultSchema);
    expect(() =>
      schema.parse({
        ok: true,
        data: { status: "submitted", ticket_number: "001/PPID/VII/2026" },
        extra: true,
      }),
    ).toThrow();
  });

  it("rejects envelope with unknown error code", () => {
    const schema = ppidToolEnvelope(createResultSchema);
    expect(() =>
      schema.parse({
        ok: false,
        error: { code: "UNKNOWN_CODE", message: "test", retryable: false },
      }),
    ).toThrow();
  });
});

describe("lookupStatusInputSchema", () => {
  it("parses by ticket_number", () => {
    expect(() =>
      lookupStatusInputSchema.parse({ ticket_number: "001/PPID/VII/2026" }),
    ).not.toThrow();
  });

  it("parses by nik", () => {
    expect(() => lookupStatusInputSchema.parse({ nik: "3520011234567890" })).not.toThrow();
  });

  it("parses a paginated NIK lookup", () => {
    expect(() =>
      lookupStatusInputSchema.parse({
        nik: "3520011234567890",
        page: 2,
        page_size: 10,
      }),
    ).not.toThrow();
  });

  it("rejects empty input", () => {
    expect(() => lookupStatusInputSchema.parse({})).toThrow();
  });

  it("rejects extra keys", () => {
    expect(() =>
      lookupStatusInputSchema.parse({ ticket_number: "001/PPID/VII/2026", extra: true }),
    ).toThrow();
  });

  it("rejects both identifiers", () => {
    expect(() =>
      lookupStatusInputSchema.parse({
        ticket_number: "001/PPID/VII/2026",
        nik: "3520011234567890",
      }),
    ).toThrow();
  });

  it("rejects pagination on a ticket lookup", () => {
    expect(() =>
      lookupStatusInputSchema.parse({
        ticket_number: "001/PPID/VII/2026",
        page: 2,
      }),
    ).toThrow();
  });

  it("rejects an invalid NIK and oversized page", () => {
    expect(() => lookupStatusInputSchema.parse({ nik: "123" })).toThrow();
    expect(() =>
      lookupStatusInputSchema.parse({
        nik: "3520011234567890",
        page_size: 11,
      }),
    ).toThrow();
  });
});

describe("permohonanInfoSchema", () => {
  it("parses a valid permohonan info", () => {
    const info = {
      record_type: "information_request",
      ticket_number: "001/PPID/VII/2026",
      parent_ticket_number: null,
      rincian_informasi: "Data anggaran",
      objection_type: null,
      objection_reason: null,
      status: "in_progress",
      created_at: "2026-07-22T07:00:00Z",
      first_responded_at: "2026-07-22T09:00:00Z",
      processed_at: null,
      admin_response: null,
      rejection_reason: null,
    };
    expect(() => permohonanInfoSchema.parse(info)).not.toThrow();
  });

  it("parses with all nullable fields populated", () => {
    const info = {
      record_type: "information_request",
      ticket_number: "001/PPID/VII/2026",
      parent_ticket_number: null,
      rincian_informasi: "Data anggaran",
      objection_type: null,
      objection_reason: null,
      status: "approved",
      created_at: "2026-07-22T07:00:00Z",
      first_responded_at: "2026-07-22T09:00:00Z",
      processed_at: "2026-07-25T10:00:00Z",
      admin_response: "Dokumen terlampir",
      rejection_reason: null,
    };
    expect(() => permohonanInfoSchema.parse(info)).not.toThrow();
  });

  it("requires first_responded_at in the status item", () => {
    expect(() =>
      permohonanInfoSchema.parse({
        record_type: "information_request",
        ticket_number: "001/PPID/VII/2026",
        parent_ticket_number: null,
        rincian_informasi: "Data",
        objection_type: null,
        objection_reason: null,
        status: "in_progress",
        created_at: "2026-07-22T07:00:00Z",
        processed_at: null,
        admin_response: null,
        rejection_reason: null,
      }),
    ).toThrow();
  });

  it("rejects info with extra keys", () => {
    expect(() =>
      permohonanInfoSchema.parse({
        record_type: "information_request",
        ticket_number: "001/PPID/VII/2026",
        parent_ticket_number: null,
        rincian_informasi: "Data",
        objection_type: null,
        objection_reason: null,
        status: "in_progress",
        created_at: "2026-07-22T07:00:00Z",
        first_responded_at: null,
        processed_at: null,
        admin_response: null,
        rejection_reason: null,
        nik: "3520011234567890",
      }),
    ).toThrow();
  });
});

describe("lookupStatusResultSchema", () => {
  it("parses a paginated result", () => {
    const result = {
      items: [
        {
          record_type: "information_request",
          ticket_number: "001/PPID/VII/2026",
          parent_ticket_number: null,
          rincian_informasi: "Data",
          objection_type: null,
          objection_reason: null,
          status: "in_progress",
          created_at: "2026-07-22T07:00:00Z",
          first_responded_at: "2026-07-22T09:00:00Z",
          processed_at: null,
          admin_response: null,
          rejection_reason: null,
        },
      ],
      server_now: "2026-07-22T10:00:00Z",
      page: 1,
      page_size: 5,
      total_items: 1,
      total_pages: 1,
    };
    expect(() => lookupStatusResultSchema.parse(result)).not.toThrow();
  });

  it("requires server_now on a status page", () => {
    expect(() =>
      lookupStatusResultSchema.parse({
        items: [],
        page: 1,
        page_size: 5,
        total_items: 0,
        total_pages: 0,
      }),
    ).toThrow();
  });

  it("parses an empty page", () => {
    expect(() =>
      lookupStatusResultSchema.parse({
        items: [],
        server_now: "2026-07-22T10:00:00Z",
        page: 1,
        page_size: 5,
        total_items: 0,
        total_pages: 0,
      }),
    ).not.toThrow();
  });

  it("rejects NIK in a result item", () => {
    expect(() =>
      lookupStatusResultSchema.parse({
        items: [
          {
            record_type: "information_request",
            ticket_number: "001/PPID/VII/2026",
            parent_ticket_number: null,
            rincian_informasi: "Data",
            objection_type: null,
            objection_reason: null,
            status: "in_progress",
            created_at: "2026-07-22T07:00:00Z",
            first_responded_at: null,
            processed_at: null,
            admin_response: null,
            rejection_reason: null,
            nik: "3520011234567890",
          },
        ],
        server_now: "2026-07-22T10:00:00Z",
        page: 1,
        page_size: 5,
        total_items: 1,
        total_pages: 1,
      }),
    ).toThrow();
  });
});

describe("lookupStatusEnvelopeSchema", () => {
  it("parses ok response with page data", () => {
    const envelope = {
      ok: true,
      data: {
        items: [],
        server_now: "2026-07-22T10:00:00Z",
        page: 1,
        page_size: 5,
        total_items: 0,
        total_pages: 0,
      },
    };
    expect(() => lookupStatusEnvelopeSchema.parse(envelope)).not.toThrow();
  });

  it("parses error response", () => {
    const envelope = {
      ok: false,
      error: { code: "TEMPORARY_FAILURE", message: "Service unavailable", retryable: true },
    };
    expect(() => lookupStatusEnvelopeSchema.parse(envelope)).not.toThrow();
  });
});

describe("validateInformationRequestInputSchema", () => {
  it("parses a complete draft", () => {
    expect(() => validateInformationRequestInputSchema.parse(validDraft)).not.toThrow();
  });

  it("rejects missing fields", () => {
    expect(() => validateInformationRequestInputSchema.parse({ nama_lengkap: "Rina" })).toThrow();
  });

  it("rejects invalid cara_memperoleh enum", () => {
    expect(() =>
      validateInformationRequestInputSchema.parse({ ...validDraft, cara_memperoleh: "invalid" }),
    ).toThrow();
  });

  it("rejects invalid cara_mendapatkan_salinan enum", () => {
    expect(() =>
      validateInformationRequestInputSchema.parse({
        ...validDraft,
        cara_mendapatkan_salinan: "invalid",
      }),
    ).toThrow();
  });
});

describe("validateResultSchema", () => {
  it("parses valid result", () => {
    expect(() => validateResultSchema.parse({ valid: true, missing_fields: [] })).not.toThrow();
  });

  it("parses invalid result with missing fields", () => {
    expect(() =>
      validateResultSchema.parse({ valid: false, missing_fields: ["nik", "email"] }),
    ).not.toThrow();
  });

  it("rejects result with extra keys", () => {
    expect(() =>
      validateResultSchema.parse({ valid: true, missing_fields: [], extra: true }),
    ).toThrow();
  });
});

describe("validateEnvelopeSchema", () => {
  it("parses ok envelope with validate result", () => {
    expect(() =>
      validateEnvelopeSchema.parse({ ok: true, data: { valid: false, missing_fields: ["nik"] } }),
    ).not.toThrow();
  });
});

describe("createInformationRequestInputSchema", () => {
  it("parses valid input with idempotency key", () => {
    const input = { ...validDraft, idempotency_key: "00000000-0000-4000-8000-000000000025" };
    expect(() => createInformationRequestInputSchema.parse(input)).not.toThrow();
  });

  it("rejects missing idempotency key", () => {
    expect(() => createInformationRequestInputSchema.parse(validDraft)).toThrow();
  });

  it("rejects invalid UUID", () => {
    expect(() =>
      createInformationRequestInputSchema.parse({ ...validDraft, idempotency_key: "not-a-uuid" }),
    ).toThrow();
  });
});

describe("createResultSchema", () => {
  it("parses submitted status", () => {
    expect(() =>
      createResultSchema.parse({ status: "submitted", ticket_number: "001/PPID/VII/2026" }),
    ).not.toThrow();
  });

  it("parses duplicate status", () => {
    expect(() =>
      createResultSchema.parse({ status: "duplicate", ticket_number: "001/PPID/VII/2026" }),
    ).not.toThrow();
  });

  it("parses unknown status", () => {
    expect(() => createResultSchema.parse({ status: "unknown", ticket_number: "" })).not.toThrow();
  });

  it("rejects invalid status", () => {
    expect(() =>
      createResultSchema.parse({ status: "invalid", ticket_number: "001/PPID/VII/2026" }),
    ).toThrow();
  });
});

describe("reconcileInputSchema", () => {
  it("parses with ticket_number", () => {
    expect(() => reconcileInputSchema.parse({ ticket_number: "001/PPID/VII/2026" })).not.toThrow();
  });

  it("rejects missing ticket_number", () => {
    expect(() => reconcileInputSchema.parse({})).toThrow();
  });
});

describe("reconcileEnvelopeSchema", () => {
  it("parses ok with array of permohonan info", () => {
    expect(() =>
      reconcileEnvelopeSchema.parse({
        ok: true,
        data: [
          {
            record_type: "information_request",
            ticket_number: "001/PPID/VII/2026",
            parent_ticket_number: null,
            rincian_informasi: "Data",
            objection_type: null,
            objection_reason: null,
            status: "approved",
            created_at: "2026-07-22T07:00:00Z",
            first_responded_at: "2026-07-22T09:00:00Z",
            processed_at: "2026-07-25T10:00:00Z",
            admin_response: "Dokumen terlampir",
            rejection_reason: null,
          },
        ],
      }),
    ).not.toThrow();
  });
});
