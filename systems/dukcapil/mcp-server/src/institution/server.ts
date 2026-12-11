import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerInstitutionSkill, reviewMetadata } from "./skill.js";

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
  {
    required: boolean;
    format: readonly string[];
    maxBytes: number;
  }
>;

type InstitutionService = {
  code: string;
  name: string;
  description: string;
  documentPolicy: DocumentPolicy;
};

export type InstitutionConfig = {
  institution: string;
  displayName: string;
  services: readonly InstitutionService[];
};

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

const genericOutputSchema = {
  success: z.literal(true),
  data: z.unknown(),
};

function signalOrNew(signal: AbortSignal | undefined): AbortSignal {
  return signal ?? new AbortController().signal;
}

function envelope(data: unknown, isError = false) {
  const result = {
    success: true as const,
    data,
  };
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
  const code = typeof candidate?.code === "string" ? candidate.code : "TEMPORARY_FAILURE";
  const message =
    typeof candidate?.message === "string"
      ? candidate.message
      : "Layanan instansi sedang tidak tersedia";
  const retryable = typeof candidate?.retryable === "boolean" ? candidate.retryable : true;
  const result = {
    success: false as const,
    error: {
      code,
      message,
      retryable,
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
      },
    },
    async (input, { signal }) => {
      try {
        const data = await client.validate(service.code, input, signalOrNew(signal));
        return envelope(data);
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
        "gov.gemastik/documentPolicy": service.documentPolicy,
        "gov.gemastik/serviceCode": service.code,
        "gov.gemastik/review": reviewMetadata(config, service),
        "gov.gemastik/skillUri": `skill://${config.institution}/layanan-warga/SKILL.md`,
      },
    },
    async (input, { signal }) => {
      try {
        const { idempotency_key, ...draft } = input as InstitutionDraft & {
          idempotency_key: string;
        };
        const validation = await client.validate(service.code, draft, signalOrNew(signal));
        if (!validation.valid) throw invalidValidation(validation);
        const data = await client.submit(service.code, draft, idempotency_key, signalOrNew(signal));
        return envelope(data);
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
  registerInstitutionSkill(server, config);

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
        "Periksa status pengajuan menggunakan nomor tiket atau NIK; hasil NIK dipaginasi. Panggil tool ini untuk setiap permintaan status, termasuk halaman berikutnya, dan jangan mengarang nomor tiket.",
      inputSchema: statusSchema,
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
        return envelope(await client.status(input, signalOrNew(signal)));
      } catch (error) {
        return errorEnvelope(error);
      }
    },
  );

  for (const service of config.services) registerServiceTools(server, client, config, service);
  return server;
}

export const DUKCAPIL_CONFIG: InstitutionConfig = {
  institution: "dukcapil",
  displayName: "Dukcapil Bojonegoro",
  services: [
    {
      code: "birth_certificate",
      name: "Akta Kelahiran",
      description: "Penerbitan dokumen akta kelahiran.",
      documentPolicy: {
        birth_statement: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
        family_card: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
        parent_id: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
      },
    },
    {
      code: "e_ktp",
      name: "KTP-el",
      description: "Pengajuan KTP elektronik baru, penggantian, atau perubahan data.",
      documentPolicy: {
        family_card: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
        supporting_letter: { required: false, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
      },
    },
    {
      code: "migration",
      name: "Pindah Datang/Keluar",
      description: "Pengajuan perpindahan domisili antarkabupaten.",
      documentPolicy: {
        family_card: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
        moving_letter: { required: true, format: ["pdf", "jpeg", "png"], maxBytes: 5_242_880 },
      },
    },
  ],
};
