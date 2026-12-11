import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  registerInstitutionSkills,
  reviewMetadata,
  serviceSkillUri,
  statusSkillUri,
  type InstitutionConfig,
  type InstitutionService,
} from "./skill.js";

export type InstitutionDocument = {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  data?: string;
  sha256?: string;
};
export type InstitutionDraft = {
  payload: Record<string, unknown>;
  documents: InstitutionDocument[];
};
export type InstitutionValidation = {
  valid: boolean;
  missing_fields: string[];
  missing_documents: string[];
  issues: string[];
};
export type InstitutionSubmission = {
  status: "submitted" | "duplicate" | "unknown";
  ticket_number: string;
};
export type InstitutionStatus = {
  ticket_number: string;
  service_code: string;
  status: string;
  applicant?: string;
  submitted_at?: string;
  updated_at?: string;
  events?: unknown[];
};
export type InstitutionStatusInput =
  | { ticket_number: string; nik?: never; page?: never; page_size?: never }
  | { ticket_number?: never; nik: string; page?: number; page_size?: number };
export type InstitutionStatusPage = {
  items: InstitutionStatus[];
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
};
export interface InstitutionClient {
  ready(signal: AbortSignal): Promise<boolean>;
  listServices(signal: AbortSignal): Promise<unknown>;
  getRequirements(serviceCode: string, signal: AbortSignal): Promise<unknown>;
  validate(
    serviceCode: string,
    draft: InstitutionDraft,
    signal: AbortSignal,
  ): Promise<InstitutionValidation>;
  submit(
    serviceCode: string,
    draft: InstitutionDraft,
    idempotencyKey: string,
    signal: AbortSignal,
  ): Promise<InstitutionSubmission>;
  status(input: InstitutionStatusInput, signal: AbortSignal): Promise<InstitutionStatusPage>;
}
type DocumentPolicy = Record<
  string,
  { required: boolean; format: readonly string[]; maxBytes: number }
>;
function documentPolicy(service: InstitutionService): DocumentPolicy {
  return Object.fromEntries(
    service.documents.map((document) => [
      document.fieldKey,
      {
        required: document.required,
        format: document.format,
        maxBytes: document.maxBytes,
      },
    ]),
  );
}

const base64Schema = z
  .string()
  .min(4)
  .max(14_000_000)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const checksumSchema = z.string().regex(/^[0-9a-fA-F]{64}$/);
const documentSchema = z.object({
  field_key: z.string().min(1).max(80),
  filename: z
    .string()
    .min(1)
    .max(255)
    .refine(
      (value) => !value.includes("/") && !value.includes("\\"),
      "filename must not contain a path",
    ),
  mime_type: z.string().min(1).max(127),
  size_bytes: z.number().int().min(1).max(10_485_760),
  data: base64Schema.optional(),
  sha256: checksumSchema.optional(),
});
const draftSchema = z.object({
  payload: z.record(z.string(), z.unknown()).default({}),
  documents: z.array(documentSchema).max(12).default([]),
});
const submitSchema = draftSchema.extend({
  documents: z.array(documentSchema.extend({ data: base64Schema, sha256: checksumSchema })).max(12),
  idempotency_key: z.uuid(),
});
const statusSchema = z.union([
  z.object({ ticket_number: z.string().min(1).max(40) }).strict(),
  z
    .object({
      nik: z.string().regex(/^\d{16}$/),
      page: z.number().int().min(1).optional(),
      page_size: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
]);
const validationOutputSchema = {
  success: z.literal(true),
  data: z.object({
    valid: z.boolean(),
    missing_fields: z.array(z.string()).max(20),
    missing_documents: z.array(z.string()).max(20),
    issues: z.array(z.string()).max(20),
  }),
};
const genericOutputSchema = { success: z.literal(true), data: z.unknown() };

function signalOrNew(signal: AbortSignal | undefined): AbortSignal {
  return signal ?? new AbortController().signal;
}
function envelope(data: unknown, isError = false) {
  const result = { success: true as const, data };
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    structuredContent: result,
  };
}
function errorEnvelope(error: unknown) {
  const candidate = error as
    | {
        code?: unknown;
        message?: unknown;
        retryable?: unknown;
        details?: unknown;
      }
    | null
    | undefined;
  const result = {
    success: false as const,
    error: {
      code: typeof candidate?.code === "string" ? candidate.code : "TEMPORARY_FAILURE",
      message:
        typeof candidate?.message === "string"
          ? candidate.message
          : "Layanan instansi sedang tidak tersedia",
      retryable: typeof candidate?.retryable === "boolean" ? candidate.retryable : true,
      ...(candidate?.details ? { details: candidate.details } : {}),
    },
  };
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    structuredContent: result,
  };
}
function invalidValidation(validation: InstitutionValidation) {
  const error = new Error("Draf belum memenuhi persyaratan layanan");
  Object.assign(error, {
    code: "INVALID_INPUT",
    retryable: false,
    details: {
      missing_fields: validation.missing_fields,
      missing_documents: validation.missing_documents,
      issues: validation.issues,
    },
  });
  return error;
}
function registerServiceTools(
  server: McpServer,
  client: InstitutionClient,
  config: InstitutionConfig,
  service: InstitutionService,
) {
  const validateName = `${config.institution}.validate_${service.code}`;
  const submitName = `${config.institution}.submit_${service.code}`;
  server.registerTool(
    validateName,
    {
      title: `Validasi ${service.name}`,
      description: `Validasi draf ${service.name} tanpa mengirim pengajuan. Panggil segera ketika data warga tersedia.`,
      inputSchema: draftSchema.shape,
      outputSchema: validationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/serviceCode": service.code,
        "gov.gemastik/operationRole": "validation",
        "gov.gemastik/skillUri": serviceSkillUri(config, service),
      },
    },
    async (input, { signal }) => {
      try {
        return envelope(await client.validate(service.code, input, signalOrNew(signal)));
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );
  server.registerTool(
    submitName,
    {
      title: `Ajukan ${service.name}`,
      description: `Kirim pengajuan ${service.name} setelah validasi berhasil.`,
      inputSchema: submitSchema.shape,
      outputSchema: genericOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "submission",
        "gov.gemastik/validationTool": validateName,
        "gov.gemastik/documentPolicy": documentPolicy(service),
        "gov.gemastik/serviceCode": service.code,
        "gov.gemastik/review": reviewMetadata(config, service),
        "gov.gemastik/skillUri": serviceSkillUri(config, service),
      },
    },
    async (input, { signal }) => {
      try {
        const { idempotency_key, ...draft } = input as InstitutionDraft & {
          idempotency_key: string;
        };
        const validation = await client.validate(service.code, draft, signalOrNew(signal));
        if (!validation.valid) throw invalidValidation(validation);
        return envelope(
          await client.submit(service.code, draft, idempotency_key, signalOrNew(signal)),
        );
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );
}

export function createInstitutionMcpServer(
  client: InstitutionClient,
  config: InstitutionConfig,
): McpServer {
  const server = new McpServer(
    { name: `${config.institution}-mcp-server`, version: "0.1.0" },
    {
      capabilities: {
        tools: {},
        resources: { listChanged: false },
        experimental: {
          "io.modelcontextprotocol/skills": { revision: "2026-07-28" },
          "io.modelcontextprotocol/files": { mode: "out-of-band", revision: "draft" },
        },
      },
    },
  );
  registerInstitutionSkills(server, config);
  server.registerTool(
    `${config.institution}.list_services`,
    {
      title: `Daftar layanan ${config.displayName}`,
      description: `Tampilkan katalog layanan ${config.displayName} yang tersedia melalui kanal digital.`,
      inputSchema: {},
      outputSchema: genericOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_input, { signal }) => {
      try {
        return envelope(await client.listServices(signalOrNew(signal)));
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );
  server.registerTool(
    `${config.institution}.get_requirements`,
    {
      title: "Persyaratan layanan",
      description: "Ambil field dan dokumen persyaratan untuk satu layanan instansi.",
      inputSchema: { service_code: z.string().min(1).max(80) },
      outputSchema: genericOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input, { signal }) => {
      try {
        return envelope(
          await client.getRequirements(
            (input as { service_code: string }).service_code,
            signalOrNew(signal),
          ),
        );
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );
  server.registerTool(
    `${config.institution}.get_application_status`,
    {
      title: "Status pengajuan",
      description:
        "Periksa status pengajuan menggunakan nomor tiket atau NIK; hasil NIK dipaginasi. Panggil tool ini untuk setiap permintaan status, termasuk halaman berikutnya, dan jangan mengarang nomor tiket. Satu panggilan cukup untuk satu nomor tiket; ulangi hanya jika warga meminta halaman berikutnya.",
      inputSchema: statusSchema,
      outputSchema: genericOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "status",
        "gov.gemastik/skillUri": statusSkillUri(config),
      },
    },
    async (input, { signal }) => {
      try {
        return envelope(await client.status(input, signalOrNew(signal)));
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );
  for (const service of config.services) registerServiceTools(server, client, config, service);
  return server;
}

export const DPMPTSP_CONFIG: InstitutionConfig = {
  institution: "dpmptsp",
  displayName: "DPMPTSP Bojonegoro",
  services: [
    {
      code: "research_clearance",
      slug: "rekomendasi-penelitian",
      name: "Rekomendasi Penelitian",
      description:
        "Surat rekomendasi penelitian, surat keterangan penelitian, KKL, KKN, praktik lapangan, atau pengabdian masyarakat. Mengurus surat pengantar penelitian untuk kegiatan di Bojonegoro, termasuk kebutuhan data desa untuk KKN. Periksa periode kegiatan, surat pengantar, dan proposal. Layanan pengajuan, bukan pelacakan status.",
      triggers: [
        "Butuh surat buat KKN, KKL, atau penelitian",
        "Mengurus rekomendasi kegiatan penelitian",
        "Menanyakan syarat surat penelitian",
      ],
      clarifications: [
        "Periksa periode kegiatan: tanggal mulai dan tanggal selesai harus jelas.",
        "Bedakan jenis pemohon perorangan atau organisasi, lalu lengkapi judul dan lokasi kegiatan.",
      ],
      boundaries: [
        "Layanan ini untuk rekomendasi kegiatan penelitian, bukan permintaan data publik atau arsip.",
        "Jika warga meminta data atau arsip, arahkan ke layanan informasi publik PPID.",
      ],
      fields: [
        { key: "applicant_name", label: "Nama pemohon", type: "text", required: true },
        {
          key: "applicant_type",
          label: "Jenis pemohon",
          type: "select",
          required: true,
          options: ["individual", "organization"],
          optionLabels: { individual: "perorangan", organization: "organisasi" },
        },
        { key: "project_title", label: "Judul kegiatan", type: "text", required: true },
        { key: "location", label: "Lokasi kegiatan", type: "textarea", required: true },
        { key: "start_date", label: "Tanggal mulai", type: "date", required: true },
        { key: "end_date", label: "Tanggal selesai", type: "date", required: true },
      ],
      documents: [
        {
          fieldKey: "research_letter",
          label: "Surat pengantar",
          required: true,
          format: ["pdf"],
          maxBytes: 5_242_880,
        },
        {
          fieldKey: "proposal",
          label: "Proposal kegiatan",
          required: true,
          format: ["pdf"],
          maxBytes: 10_485_760,
        },
      ],
      sourceLimits: [
        "Katalog ini tidak memuat biaya atau jangka waktu penerbitan rekomendasi; jangan mengarang nilainya.",
      ],
    },
    {
      code: "advertisement_permit",
      slug: "izin-reklame",
      name: "Izin Reklame",
      description:
        "Izin reklame, izin papan iklan, billboard, baliho, spanduk, atau reklame usaha. Mengajukan pemasangan reklame pada lokasi tertentu. Bedakan desain reklame dan foto lokasi. Layanan pengajuan, bukan pelacakan status.",
      triggers: [
        "Mau pasang papan iklan, baliho, atau billboard",
        "Mengurus izin reklame usaha",
        "Menanyakan syarat izin reklame",
      ],
      clarifications: [
        "Bedakan desain reklame dari foto lokasi pemasangan; keduanya berkas terpisah.",
        "Pastikan lokasi, ukuran, dan durasi pemasangan diisi sebelum validasi.",
      ],
      boundaries: [
        "Layanan ini untuk pengajuan izin reklame, bukan pengecekan izin yang sudah terbit.",
        "Jangan menyatakan izin disetujui sebelum ada bukti dari instansi.",
      ],
      fields: [
        { key: "applicant_name", label: "Nama pemohon", type: "text", required: true },
        {
          key: "business_name",
          label: "Nama usaha atau organisasi",
          type: "text",
          required: true,
        },
        {
          key: "placement",
          label: "Lokasi pemasangan",
          type: "textarea",
          required: true,
        },
        { key: "dimensions", label: "Ukuran reklame", type: "text", required: true },
        { key: "duration", label: "Durasi pemasangan", type: "text", required: true },
      ],
      documents: [
        {
          fieldKey: "design",
          label: "Desain reklame",
          required: true,
          format: ["pdf", "jpeg", "png"],
          maxBytes: 10_485_760,
        },
        {
          fieldKey: "location_photo",
          label: "Foto lokasi",
          required: true,
          format: ["jpeg", "png"],
          maxBytes: 5_242_880,
        },
      ],
      sourceLimits: [
        "Katalog ini tidak memuat retribusi atau jangka waktu izin reklame; jangan mengarang nilainya.",
      ],
    },
    {
      code: "health_worker_permit",
      slug: "izin-tenaga-kesehatan",
      name: "Izin Tenaga Kesehatan",
      description:
        "Izin praktik tenaga kesehatan atau tenaga medis: bidan, perawat, apoteker, dokter. Mengurus izin praktik di fasilitas kesehatan. Petakan profesi dan jelaskan tahap eksternal sesuai respons instansi. Tiket hanya bukti penerimaan pengajuan.",
      triggers: [
        "Saya bidan mau mengurus izin praktik",
        "Perawat atau tenaga kesehatan mengajukan izin praktik",
        "Menanyakan syarat izin tenaga kesehatan",
      ],
      clarifications: [
        "Petakan profesi ke pilihan nurse, midwife, pharmacist, doctor, atau other.",
        "Perjelas nama fasilitas dan alamat praktik sebelum validasi.",
      ],
      boundaries: [
        "Tiket dari layanan ini hanya membuktikan pengajuan diterima, bukan izin disetujui.",
        "Jangan mengklaim tahap OSS atau sistem nasional berhasil; jelaskan sesuai respons instansi.",
      ],
      fields: [
        {
          key: "applicant_name",
          label: "Nama tenaga kesehatan",
          type: "text",
          required: true,
        },
        {
          key: "nik",
          label: "NIK",
          type: "text",
          required: true,
          pattern: "^[0-9]{16}$",
        },
        {
          key: "profession",
          label: "Profesi",
          type: "select",
          required: true,
          options: ["nurse", "midwife", "pharmacist", "doctor", "other"],
          optionLabels: {
            nurse: "perawat",
            midwife: "bidan",
            pharmacist: "apoteker",
            doctor: "dokter",
            other: "lainnya",
          },
        },
        { key: "facility_name", label: "Nama fasilitas", type: "text", required: true },
        {
          key: "service_address",
          label: "Alamat praktik",
          type: "textarea",
          required: true,
        },
      ],
      documents: [
        {
          fieldKey: "identity",
          label: "Identitas pemohon",
          required: true,
          format: ["pdf", "jpeg", "png"],
          maxBytes: 5_242_880,
        },
        {
          fieldKey: "diploma",
          label: "Ijazah atau sertifikat profesi",
          required: true,
          format: ["pdf"],
          maxBytes: 10_485_760,
        },
        {
          fieldKey: "practice_recommendation",
          label: "Rekomendasi praktik",
          required: true,
          format: ["pdf"],
          maxBytes: 5_242_880,
        },
      ],
      externalHandoff:
        "Instansi dapat menyatakan bahwa tahap lanjutan memerlukan OSS atau sistem nasional terkait. Sistem ini tidak mengklaim tahap eksternal berhasil; sampaikan hanya apa yang dikembalikan instansi.",
      sourceLimits: [
        "Katalog ini tidak memuat biaya atau jangka waktu izin praktik; jangan mengarang nilainya.",
        "Nomor tiket bukan bukti izin disetujui; status akhir tetap berasal dari instansi.",
      ],
    },
  ],
  statusSkill: {
    slug: "status-dpmptsp",
    name: "Status Pengajuan DPMPTSP",
    description:
      "Cek status izin dan pengajuan DPMPTSP: cek izin reklame saya, status rekomendasi penelitian, izin tenaga kesehatan, sudah diproses atau selesai. Lacak nomor tiket DPMPTSP. Bukan layanan pengajuan baru.",
    toolName: "dpmptsp.get_application_status",
    triggers: [
      "Cek izin reklame saya",
      "Status pengajuan penelitian atau izin praktik",
      "Lacak nomor tiket DPMPTSP",
    ],
    boundaries: [
      "Jangan membuat draf atau mengirim pengajuan baru dari layanan status.",
      "Jangan menyimpulkan izin disetujui hanya dari nomor tiket.",
    ],
    resultNotes: [
      "Status yang dikembalikan instansi adalah sumber kebenaran; jelaskan apa adanya.",
      "Hasil berdasarkan NIK dapat berisi beberapa izin dan dipaginasi.",
      "Nomor tiket adalah kunci utama; gunakan NIK hanya bila warga tidak punya nomor tiket.",
    ],
  },
};
