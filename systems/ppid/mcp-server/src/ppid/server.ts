import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { InformationRequestDraft, ObjectionDraft, PpidClient } from "./client.js";
import { projectSafeStatus, projectSafeStatusPage, assertSafeOutput } from "./projection.js";
import { PpidError, SAFE_ERROR_MESSAGES, type ValidationDetails } from "./errors.js";
import type { PpidContractValidators } from "./contracts.js";
import {
  PPID_INFORMATION_FORM_METADATA,
  PPID_INFORMATION_REVIEW_METADATA,
  PPID_INFORMATION_SKILL_URI,
  PPID_OBJECTION_FORM_METADATA,
  PPID_OBJECTION_REVIEW_METADATA,
  PPID_OBJECTION_SKILL_URI,
  PPID_PUBLIC_INFORMATION_SKILL_URI,
  PPID_STATUS_SKILL_URI,
  registerPpidSkills,
} from "./skill.js";
import { z } from "zod";
import { PPID_INFORMATION_FORM_APP_HTML, PPID_INFORMATION_FORM_APP_URI } from "./form-app.js";

const extApps = createRequire(__filename)("@modelcontextprotocol/ext-apps/server") as {
  registerAppResource: (...args: unknown[]) => unknown;
  registerAppTool: (...args: unknown[]) => unknown;
  RESOURCE_MIME_TYPE: string;
};

const draftSchema = z.object({
  nama_lengkap: z.string().min(1).max(255),
  nik: z.string().regex(/^\d{16}$/),
  alamat: z.string().min(1).max(5000),
  pekerjaan: z.string().min(1).max(255),
  no_telpon: z.string().regex(/^\d{8,15}$/),
  email: z.email().max(255),
  rincian_informasi: z.string().min(1).max(20000),
  tujuan_penggunaan: z.string().min(1).max(20000),
  cara_memperoleh: z.enum(["melihat_membaca", "mendengarkan", "salinan"]),
  cara_mendapatkan_salinan: z.enum(["ambil_langsung", "email", "pos", "kurir"]),
});

const documentAttachmentSchema = z.object({
  data: z.string().min(1).max(14_000_000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  filename: z
    .string()
    .min(1)
    .max(255)
    .refine(
      (value) => !value.includes("/") && !value.includes("\\") && value !== "." && value !== "..",
      "filename must not contain a path",
    ),
  mime_type: z.string().min(1).max(127),
});

const informationRequestDocumentPolicy = {
  ktp: {
    required: true,
    format: ["pdf", "jpeg", "png"],
    maxBytes: 5_242_880,
  },
  tor: {
    required: false,
    format: ["pdf", "docx"],
    maxBytes: 10_485_760,
  },
} as const;

const objectionDocumentPolicy = {
  ktp: {
    required: false,
    format: ["pdf", "jpeg", "png"],
    maxBytes: 5_242_880,
  },
  dokumen_pendukung: {
    required: false,
    format: ["pdf", "docx"],
    maxBytes: 10_485_760,
  },
} as const;

const lookupInputSchema = z.union([
  z.object({ ticket_number: z.string().min(1).max(50) }).strict(),
  z
    .object({
      nik: z.string().regex(/^\d{16}$/),
      page: z.number().int().min(1).default(1),
      page_size: z.number().int().min(1).max(10).default(5),
    })
    .strict(),
]);

const objectionDraftSchema = z.object({
  nomor_permohonan: z.string().min(1).max(50),
  nama_lengkap: z.string().min(2).max(255),
  email: z.email().max(255),
  alamat: z.string().min(5).max(5000),
  no_telpon: z.string().min(8).max(30),
  jenis_keberatan: z.enum([
    "Penolakan atas permintaan informasi berdasarkan alasan pengecualian",
    "Tidak disediakannya informasi berkala",
    "Tidak ditanggapinya permintaan informasi",
    "Permintaan informasi ditanggapi tidak sebagaimana yang diminta",
    "Tidak dipenuhinya permintaan informasi",
    "Pengenaan biaya yang tidak wajar",
    "Penyampaian informasi yang melebihi waktu yang diatur",
  ]),
  alasan_keberatan: z.string().min(10).max(20000),
  kasus_posisi: z.string().min(10).max(20000),
});

const partialDraftSchema = draftSchema.strict().partial();
const partialObjectionDraftSchema = objectionDraftSchema.strict().partial();
const draftFields = Object.keys(draftSchema.shape);
const objectionDraftFields = Object.keys(objectionDraftSchema.shape);

function validationIssues(error: z.ZodError): { fields: string[]; issues: string[] } {
  const fields: string[] = [];
  const issues: string[] = [];
  for (const issue of error.issues.slice(0, 20)) {
    const field = issue.path.length > 0 ? issue.path.join(".") : "draft";
    if (!fields.includes(field)) fields.push(field);
    issues.push(`${field}: ${issue.message}`.slice(0, 240));
  }
  return { fields, issues };
}

function localPartialValidation(
  input: unknown,
  schema: {
    safeParse(
      value: unknown,
    ): { success: true; data: unknown } | { success: false; error: z.ZodError };
  },
  requiredFields: string[],
): { valid: boolean; missing_fields: string[]; issues?: string[] } {
  const parsed = schema.safeParse(input);
  const record =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const missingFields = requiredFields.filter((field) => !(field in record));
  const issues = parsed.success ? { fields: [], issues: [] } : validationIssues(parsed.error);
  const missing = [...new Set([...missingFields, ...issues.fields])].slice(0, 20);
  return {
    valid: parsed.success && missing.length === 0,
    missing_fields: missing,
    ...(issues.issues.length > 0 || missingFields.length > 0
      ? {
          issues: [
            ...issues.issues,
            ...(missingFields.length > 0
              ? [`Field wajib belum tersedia: ${missingFields.join(", ")}`]
              : []),
          ].slice(0, 20),
        }
      : {}),
  };
}

function validationDetails(output: {
  missing_fields: string[];
  issues?: string[];
}): ValidationDetails {
  return {
    fields: output.missing_fields.slice(0, 20),
    issues: (output.issues ?? []).slice(0, 20),
  };
}

function invalidValidationError(output: {
  missing_fields: string[];
  issues?: string[];
}): PpidError {
  return new PpidError(
    "INVALID_INPUT",
    SAFE_ERROR_MESSAGES.INVALID_INPUT,
    false,
    validationDetails(output),
  );
}

const validationOutputSchema = {
  success: z.literal(true),
  data: z.object({
    valid: z.boolean(),
    missing_fields: z.array(z.string()).max(20),
    required_documents: z.array(z.string()).max(20).optional(),
    issues: z.array(z.string()).max(20).optional(),
  }),
};

const createOutputSchema = {
  success: z.literal(true),
  data: z.object({
    status: z.enum(["submitted", "duplicate", "unknown"]),
    ticket_number: z.string().min(1).max(50),
  }),
};

const safeStatusOutputItemSchema = z.object({
  record_type: z.enum(["information_request", "objection"]),
  ticket_number: z.string(),
  parent_ticket_number: z.string().nullable(),
  rincian_informasi: z.string(),
  objection_type: z.string().nullable(),
  objection_reason: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  processed_at: z.string().nullable(),
  admin_response: z.string().nullable(),
  rejection_reason: z.string().nullable(),
});

const statusOutputSchema = {
  success: z.literal(true),
  data: z.object({
    items: z.array(safeStatusOutputItemSchema).max(10),
    page: z.number().int().positive(),
    page_size: z.number().int().positive().max(10),
    total_items: z.number().int().nonnegative(),
    total_pages: z.number().int().nonnegative(),
  }),
};

const publicInformationOutputSchema = {
  success: z.literal(true),
  data: z.object({
    items: z.array(
      z.object({
        ticket_number: z.string(),
        rincian_informasi: z.string(),
        status: z.enum(["approved", "rejected"]),
        created_at: z.string(),
        processed_at: z.string(),
      }),
    ),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    page_size: z.number().int().positive(),
    years: z.array(z.number().int()),
  }),
};

const statisticsOutputSchema = {
  success: z.literal(true),
  data: z.object({
    information_requests: z.object({
      total: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      approved: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
    }),
    objections: z.object({
      total: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      responded: z.number().int().nonnegative(),
    }),
  }),
};

const publicInformationSearchSchema = z.object({
  search: z.string().max(500).optional(),
  decision: z.enum(["all", "approved", "rejected"]).default("all"),
  page: z.number().int().min(1).default(1),
  page_size: z.number().int().min(1).max(50).default(10),
  year: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
});

const reconcileInputSchema = z.object({
  idempotency_key: z.uuid(),
});

const NOOP_CONTRACTS: PpidContractValidators = {
  operationIds: () => [],
  toolNames: () => [],
  assertIntegrationRequest: () => {},
  assertIntegrationResponse: () => {},
  assertMcpOutput: () => {},
};

function result(
  contracts: PpidContractValidators,
  toolName: string,
  envelope: Record<string, unknown>,
  isError = false,
) {
  try {
    assertSafeOutput(envelope);
    contracts.assertMcpOutput(toolName, envelope);
  } catch (err) {
    if (isError) throw err;
    return result(
      contracts,
      toolName,
      {
        success: false,
        error: {
          code: "UPSTREAM_CONTRACT_INVALID",
          message: SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
          retryable: false,
        },
      },
      true,
    );
  }
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
    structuredContent: envelope,
  };
}

function errorResult(contracts: PpidContractValidators, toolName: string, error: PpidError) {
  return result(
    contracts,
    toolName,
    {
      success: false,
      error: {
        code: error.code,
        message: SAFE_ERROR_MESSAGES[error.code],
        retryable: error.retryable,
        ...(error.validation ? { details: error.validation } : {}),
      },
    },
    true,
  );
}

function toRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function registerPpidTools(
  server: McpServer,
  client: PpidClient,
  contracts: PpidContractValidators,
) {
  server.registerTool(
    "ppid.open_information_form",
    {
      title: "Open Information Request Form",
      description:
        "Tampilkan formulir Permohonan Informasi PPID pada host MCP Apps. Tool ini hanya membuka tampilan dan tidak mengirim permohonan.",
      inputSchema: z.object({}).strict().shape,
      outputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "read",
        "gov.gemastik/skillUri": PPID_INFORMATION_SKILL_URI,
        ui: { resourceUri: PPID_INFORMATION_FORM_APP_URI },
      },
    },
    () => ({
      content: [
        {
          type: "text" as const,
          text:
            "Formulir Permohonan Informasi siap diisi. Pengiriman tetap dilakukan warga melalui tombol Kirim setelah data dan berkas diperiksa.",
        },
      ],
      structuredContent: {},
    }),
  );

  server.registerTool(
    "ppid.validate_information_request",
    {
      title: "Validate Information Request",
      description:
        "Panggil tool ini segera ketika field draf tersedia; jangan membalas bahwa validasi akan dilakukan. Tool memvalidasi draf tanpa mengirimkannya. Jika hasil valid=true, validasi sudah selesai: lanjutkan ke persiapan lampiran dan gate pengajuan sesuai skill.",
      inputSchema: partialDraftSchema.shape,
      outputSchema: validationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "validation",
        "gov.gemastik/skillUri": PPID_INFORMATION_SKILL_URI,
      },
    },
    async (input, { signal }) => {
      try {
        const local = localPartialValidation(input, partialDraftSchema, draftFields);
        if (!local.valid) {
          return result(contracts, "ppid.validate_information_request", {
            success: true,
            data: local,
          });
        }
        const data = await client.validate(input as InformationRequestDraft, signal);
        return result(contracts, "ppid.validate_information_request", {
          success: true,
          data: toRecord(data),
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.validate_information_request", err);
        }
        throw err;
      }
    },
  );

  extApps.registerAppTool(
    server,
    "ppid.create_information_request",
    {
      title: "Create Information Request",
      description: "Kirim permohonan informasi atas nama warga",
      inputSchema: draftSchema.extend({
        idempotency_key: z.uuid(),
        ktp: documentAttachmentSchema,
        tor: documentAttachmentSchema.optional(),
      }).shape,
      outputSchema: createOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "submission",
        "gov.gemastik/validationTool": "ppid.validate_information_request",
        "gov.gemastik/reconcileTool": "ppid.reconcile_information_request",
        "gov.gemastik/documentPolicy": informationRequestDocumentPolicy,
        "gov.gemastik/review": PPID_INFORMATION_REVIEW_METADATA,
        "gov.gemastik/form": PPID_INFORMATION_FORM_METADATA,
        "gov.gemastik/formUiResource": PPID_INFORMATION_FORM_APP_URI,
        ui: { resourceUri: PPID_INFORMATION_FORM_APP_URI },
        "gov.gemastik/skillUri": PPID_INFORMATION_SKILL_URI,
      },
    },
    async (
      input: z.infer<typeof draftSchema> & {
        idempotency_key: string;
        ktp: z.infer<typeof documentAttachmentSchema>;
        tor?: z.infer<typeof documentAttachmentSchema>;
      },
      { signal }: { signal: AbortSignal },
    ) => {
      try {
        const validation = await client.validate(
          Object.fromEntries(
            Object.entries(input).filter(
              ([key]) => !["idempotency_key", "ktp", "tor"].includes(key),
            ),
          ) as unknown as InformationRequestDraft,
          signal,
        );
        if (!validation.valid) throw invalidValidationError(validation);
        const data = await client.createWithDocuments(input, signal);
        return result(contracts, "ppid.create_information_request", {
          success: true,
          data: toRecord(data),
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.create_information_request", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.validate_objection",
    {
      title: "Validate Information Objection",
      description:
        "Panggil tool ini segera ketika field draf keberatan tersedia; tool memvalidasi kelengkapan dan kecocokan pemohon tanpa mengirim keberatan.",
      inputSchema: partialObjectionDraftSchema.shape,
      outputSchema: validationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "validation",
        "gov.gemastik/skillUri": PPID_OBJECTION_SKILL_URI,
      },
    },
    async (input, { signal }) => {
      try {
        const local = localPartialValidation(
          input,
          partialObjectionDraftSchema,
          objectionDraftFields,
        );
        if (!local.valid) {
          return result(contracts, "ppid.validate_objection", { success: true, data: local });
        }
        const data = await client.validateObjection(input as ObjectionDraft, signal);
        return result(contracts, "ppid.validate_objection", {
          success: true,
          data: toRecord(data),
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.validate_objection", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.create_objection",
    {
      title: "Create Information Objection",
      description: "Ajukan keberatan atas permohonan informasi PPID yang sudah ada",
      inputSchema: objectionDraftSchema.extend({
        idempotency_key: z.uuid(),
        ktp: documentAttachmentSchema.optional(),
        dokumen_pendukung: documentAttachmentSchema.optional(),
      }).shape,
      outputSchema: createOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "submission",
        "gov.gemastik/validationTool": "ppid.validate_objection",
        "gov.gemastik/documentPolicy": objectionDocumentPolicy,
        "gov.gemastik/review": PPID_OBJECTION_REVIEW_METADATA,
        "gov.gemastik/form": PPID_OBJECTION_FORM_METADATA,
        "gov.gemastik/skillUri": PPID_OBJECTION_SKILL_URI,
      },
    },
    async (input, { signal }) => {
      try {
        const validation = await client.validateObjection(
          Object.fromEntries(
            Object.entries(input).filter(
              ([key]) => !["idempotency_key", "ktp", "dokumen_pendukung"].includes(key),
            ),
          ) as unknown as ObjectionDraft,
          signal,
        );
        if (!validation.valid) throw invalidValidationError(validation);
        const requestSignal = signal;
        const data =
          input.ktp || input.dokumen_pendukung
            ? await client.createObjectionWithDocuments(input, requestSignal)
            : await client.createObjection(input, requestSignal);
        return result(contracts, "ppid.create_objection", { success: true, data: toRecord(data) });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.create_objection", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.lookup_status",
    {
      title: "Look Up Status",
      description:
        "Periksa status permohonan informasi berdasarkan nomor tiket atau NIK. Hasil NIK dipaginasi; panggil tool ini untuk setiap permintaan status, termasuk halaman berikutnya, dan jangan mengarang nomor tiket. Satu panggilan cukup untuk satu nomor tiket; ulangi hanya jika warga meminta halaman berikutnya.",
      inputSchema: lookupInputSchema,
      outputSchema: statusOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "status",
        "gov.gemastik/skillUri": PPID_STATUS_SKILL_URI,
      },
    },
    async (input, { signal }) => {
      try {
        const data = await client.lookup(input, signal);
        const safe = projectSafeStatusPage(data);
        return result(contracts, "ppid.lookup_status", { success: true, data: toRecord(safe) });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.lookup_status", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.search_public_information",
    {
      title: "Search Public Information",
      description: "Cari arsip publik permohonan informasi PPID yang telah selesai",
      inputSchema: publicInformationSearchSchema.shape,
      outputSchema: publicInformationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "read",
        "gov.gemastik/skillUri": PPID_PUBLIC_INFORMATION_SKILL_URI,
      },
    },
    async (input, { signal }) => {
      try {
        const data = await client.searchPublicInformation(input, signal);
        return result(contracts, "ppid.search_public_information", {
          success: true,
          data: toRecord(data),
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.search_public_information", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.get_service_statistics",
    {
      title: "Get PPID Service Statistics",
      description: "Tampilkan statistik agregat permohonan dan keberatan",
      inputSchema: {},
      outputSchema: statisticsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "read",
        "gov.gemastik/skillUri": PPID_PUBLIC_INFORMATION_SKILL_URI,
      },
    },
    async (_input, { signal }) => {
      try {
        const data = await client.getServiceStatistics(signal);
        return result(contracts, "ppid.get_service_statistics", {
          success: true,
          data: toRecord(data),
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.get_service_statistics", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.reconcile_information_request",
    {
      title: "Reconcile Information Request",
      description: "Rekonsiliasi permohonan idempoten yang telah dikirim sebelumnya",
      inputSchema: reconcileInputSchema.shape,
      outputSchema: statusOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "reconciliation",
        "gov.gemastik/skillUri": [PPID_INFORMATION_SKILL_URI, PPID_OBJECTION_SKILL_URI],
      },
    },
    async (input, { signal }) => {
      try {
        const data = await client.reconcile(input, signal);
        const safe = data.map(projectSafeStatus);
        return result(contracts, "ppid.reconcile_information_request", {
          success: true,
          data: {
            items: safe,
            page: 1,
            page_size: Math.min(Math.max(safe.length, 1), 10),
            total_items: safe.length,
            total_pages: safe.length > 0 ? 1 : 0,
          },
        });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.reconcile_information_request", err);
        }
        throw err;
      }
    },
  );
}

export function createPpidMcpServer(
  client: PpidClient,
  contracts: PpidContractValidators,
): McpServer {
  const server = new McpServer(
    { name: "ppid-mcp-server", version: "2.0.0" },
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
  registerPpidSkills(server);
  extApps.registerAppResource(
    server,
    "PPID Form App",
    PPID_INFORMATION_FORM_APP_URI,
    {
      title: "Formulir Permohonan Informasi",
      description:
        "Aplikasi formulir PPID untuk host MCP Apps. Membaca state draf yang diizinkan dan mengirim perubahan kolom kepada host.",
      mimeType: extApps.RESOURCE_MIME_TYPE,
    },
    () => ({
      contents: [
        {
          uri: PPID_INFORMATION_FORM_APP_URI,
          mimeType: extApps.RESOURCE_MIME_TYPE,
          text: PPID_INFORMATION_FORM_APP_HTML,
        },
      ],
    }),
  );
  registerPpidTools(server, client, contracts);
  return server;
}

export function createPpidServer(client: PpidClient) {
  return {
    createServer() {
      return Promise.resolve(createPpidMcpServer(client, NOOP_CONTRACTS));
    },
    async readiness(signal: AbortSignal) {
      return client.ready(signal);
    },
  };
}
