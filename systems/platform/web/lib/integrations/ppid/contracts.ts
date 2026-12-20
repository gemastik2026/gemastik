import { z } from "zod";

export type PpidToolEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: PpidErrorCode; message: string; retryable: boolean } };

export const ppidErrorCodeSchema = z.enum([
  "INVALID_INPUT",
  "RATE_LIMITED",
  "POLICY_DENIED",
  "IDEMPOTENCY_CONFLICT",
  "TEMPORARY_FAILURE",
]);
export type PpidErrorCode = z.infer<typeof ppidErrorCodeSchema>;

export const ppidErrorSchema = z
  .object({
    code: ppidErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean(),
  })
  .strict();

export function ppidToolEnvelope<T>(dataSchema: z.ZodType<T>) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data: dataSchema }).strict(),
    z.object({ ok: z.literal(false), error: ppidErrorSchema }).strict(),
  ]);
}

const lookupPageSchema = z.object({
  page: z.number().int().min(1).default(1),
  page_size: z.number().int().min(1).max(10).default(5),
});

export const lookupStatusInputSchema = z.union([
  z
    .object({
      ticket_number: z.string().min(1).max(50),
    })
    .strict(),
  z
    .object({
      nik: z.string().regex(/^\d{16}$/),
      ...requiredValue(lookupPageSchema.shape),
    })
    .strict(),
]);

export const permohonanInfoSchema = z
  .object({
    record_type: z.enum(["information_request", "objection"]),
    ticket_number: z.string(),
    parent_ticket_number: z.string().nullable(),
    rincian_informasi: z.string(),
    objection_type: z.string().nullable(),
    objection_reason: z.string().nullable(),
    status: z.string(),
    created_at: z.string(),
    first_responded_at: z.string().nullable(),
    processed_at: z.string().nullable(),
    admin_response: z.string().nullable(),
    rejection_reason: z.string().nullable(),
  })
  .strict();

export const lookupStatusResultSchema = z
  .object({
    items: z.array(permohonanInfoSchema).max(10),
    server_now: z.string(),
    page: z.number().int().positive(),
    page_size: z.number().int().positive().max(10),
    total_items: z.number().int().nonnegative(),
    total_pages: z.number().int().nonnegative(),
  })
  .strict();
export const lookupStatusEnvelopeSchema = ppidToolEnvelope(lookupStatusResultSchema);

export const validateInformationRequestInputSchema = z
  .object({
    nama_lengkap: z.string(),
    nik: z.string(),
    alamat: z.string(),
    pekerjaan: z.string(),
    no_telpon: z.string(),
    email: z.string(),
    rincian_informasi: z.string(),
    tujuan_penggunaan: z.string(),
    cara_memperoleh: z.enum(["melihat_membaca", "mendengarkan", "salinan"]),
    cara_mendapatkan_salinan: z.enum(["ambil_langsung", "email", "pos", "kurir"]),
  })
  .strict();

export const validateResultSchema = z
  .object({
    valid: z.boolean(),
    missing_fields: z.array(z.string()),
  })
  .strict();

export const validateEnvelopeSchema = ppidToolEnvelope(validateResultSchema);

export const createInformationRequestInputSchema = validateInformationRequestInputSchema.extend({
  idempotency_key: z.uuid(),
});

export const createResultSchema = z
  .object({
    status: z.enum(["submitted", "duplicate", "unknown"]),
    ticket_number: z.string(),
  })
  .strict();

export const createEnvelopeSchema = ppidToolEnvelope(createResultSchema);

export const reconcileInputSchema = z
  .object({
    ticket_number: z.string(),
  })
  .strict();

export const reconcileEnvelopeSchema = ppidToolEnvelope(z.array(permohonanInfoSchema));

export type PermohonanInfo = z.infer<typeof permohonanInfoSchema>;
export type LookupStatusInput = z.infer<typeof lookupStatusInputSchema>;
export type ValidateInformationRequestInput = z.infer<typeof validateInformationRequestInputSchema>;
export type ValidateResult = z.infer<typeof validateResultSchema>;
export type CreateInformationRequestInput = z.infer<typeof createInformationRequestInputSchema>;
export type CreateResult = z.infer<typeof createResultSchema>;
export type ReconcileInput = z.infer<typeof reconcileInputSchema>;

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
