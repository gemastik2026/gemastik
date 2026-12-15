import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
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
import {
  PPID_INFORMATION_FORM_APP_HTML,
  PPID_INFORMATION_FORM_APP_URI,
  PPID_OBJECTION_FORM_APP_URI,
} from "./form-app.js";

import { formOpenMetadata, registerAppAwareTool, registerUiApp } from "@gemastik/mcp-apps/server";
import { buildAppMetadata, type FormMetadata } from "@gemastik/mcp-apps/contract";
import { SEARCH_APP_HTML, STATUS_APP_HTML } from "@gemastik/mcp-apps/ui";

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

const validationOutputSchema = z.object({
  success: z.literal(true),
  data: z.object({
    valid: z.boolean(),
    missing_fields: z.array(z.string()).max(20),
    required_documents: z.array(z.string()).max(20).optional(),
    issues: z.array(z.string()).max(20).optional(),
  }),
});

const createOutputSchema = z.object({
  success: z.literal(true),
  data: z.object({
    status: z.enum(["submitted", "duplicate", "unknown"]),
    ticket_number: z.string().min(1).max(50),
  }),
});

const safeStatusOutputItemSchema = z.object({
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
});

const statusOutputSchema = z.object({
  success: z.literal(true),
  data: z.object({
    items: z.array(safeStatusOutputItemSchema).max(10),
    server_now: z.string(),
    page: z.number().int().positive(),
    page_size: z.number().int().positive().max(10),
    total_items: z.number().int().nonnegative(),
    total_pages: z.number().int().nonnegative(),
  }),
});

const publicInformationOutputSchema = z.object({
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
});

const statisticsOutputSchema = z.object({
  success: z.literal(true),
  data: z.object({
    information_requests: z.object({
      total: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      in_progress: z.number().int().nonnegative(),
      approved: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
    }),
    objections: z.object({
      total: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      in_progress: z.number().int().nonnegative(),
      responded: z.number().int().nonnegative(),
    }),
  }),
});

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
    "ppid.validate_information_request",
    {
      title: "Validate Information Request",
      description:
        "Panggil tool ini segera ketika field draf tersedia; jangan membalas bahwa validasi akan dilakukan. Tool memvalidasi draf tanpa mengirimkannya. Jika hasil valid=true, validasi sudah selesai: lanjutkan ke persiapan lampiran dan gate pengajuan sesuai skill.",
      inputSchema: partialDraftSchema,
      outputSchema: validationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "validation",
        "gov.gemastik/operationClass": "draft",
        "gov.gemastik/skillUri": PPID_INFORMATION_SKILL_URI,
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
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

  registerAppAwareTool(
    server,
    "ppid.create_information_request",
    {
      title: "Create Information Request",
      description: "Kirim permohonan informasi atas nama warga",
      inputSchema: draftSchema.extend({
        idempotency_key: z.uuid(),
        ktp: documentAttachmentSchema,
        tor: documentAttachmentSchema.optional(),
      }),
      outputSchema: createOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "submission",
        "gov.gemastik/operationClass": "transaction",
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
      ctx: ServerContext,
    ) => {
      const signal = ctx.mcpReq.signal;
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
      inputSchema: partialObjectionDraftSchema,
      outputSchema: validationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "validation",
        "gov.gemastik/operationClass": "draft",
        "gov.gemastik/skillUri": PPID_OBJECTION_SKILL_URI,
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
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

  registerAppAwareTool(
    server,
    "ppid.create_objection",
    {
      title: "Create Information Objection",
      description: "Ajukan keberatan atas permohonan informasi PPID yang sudah ada",
      inputSchema: objectionDraftSchema.extend({
        idempotency_key: z.uuid(),
        ktp: documentAttachmentSchema.optional(),
        dokumen_pendukung: documentAttachmentSchema.optional(),
      }),
      outputSchema: createOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "submission",
        "gov.gemastik/operationClass": "transaction",
        "gov.gemastik/validationTool": "ppid.validate_objection",
        "gov.gemastik/reconcileTool": "ppid.reconcile_information_request",
        "gov.gemastik/documentPolicy": objectionDocumentPolicy,
        "gov.gemastik/review": PPID_OBJECTION_REVIEW_METADATA,
        "gov.gemastik/form": PPID_OBJECTION_FORM_METADATA,
        "gov.gemastik/formUiResource": PPID_OBJECTION_FORM_APP_URI,
        "gov.gemastik/mcpApp": buildAppMetadata({
          view: "form",
          skillUri: PPID_OBJECTION_SKILL_URI,
          openerTool: "ppid.open_objection_form",
          resourceUri: PPID_OBJECTION_FORM_APP_URI,
          operations: {
            validate: "ppid.validate_objection",
            submit: "ppid.create_objection",
            reconcile: "ppid.reconcile_information_request",
          },
          appTools: ["read_form_draft", "save_form_draft"],
        }),
        "gov.gemastik/skillUri": PPID_OBJECTION_SKILL_URI,
        ui: { resourceUri: PPID_OBJECTION_FORM_APP_URI },
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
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
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/skillUri": PPID_STATUS_SKILL_URI,
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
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
      inputSchema: publicInformationSearchSchema,
      outputSchema: publicInformationOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "read",
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/skillUri": PPID_PUBLIC_INFORMATION_SKILL_URI,
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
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
      inputSchema: z.object({}),
      outputSchema: statisticsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "read",
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/skillUri": PPID_PUBLIC_INFORMATION_SKILL_URI,
      },
    },
    async (_input, ctx) => {
      const signal = ctx.mcpReq.signal;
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
      inputSchema: reconcileInputSchema,
      outputSchema: statusOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/operationRole": "reconciliation",
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/skillUri": [PPID_INFORMATION_SKILL_URI, PPID_OBJECTION_SKILL_URI],
      },
    },
    async (input, ctx) => {
      const signal = ctx.mcpReq.signal;
      try {
        const data = await client.reconcile(input, signal);
        const safe = data.map(projectSafeStatus);
        return result(contracts, "ppid.reconcile_information_request", {
          success: true,
          data: {
            items: safe,
            server_now: new Date().toISOString(),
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
  const informationApp = buildAppMetadata({
    view: "form",
    skillUri: PPID_INFORMATION_SKILL_URI,
    openerTool: "ppid.open_information_form",
    resourceUri: PPID_INFORMATION_FORM_APP_URI,
    operations: {
      validate: "ppid.validate_information_request",
      submit: "ppid.create_information_request",
      reconcile: "ppid.reconcile_information_request",
    },
    appTools: ["read_form_draft", "save_form_draft"],
  });
  registerUiApp({
    server,
    toolName: "ppid.open_information_form",
    title: "Open Information Request Form",
    description:
      "Tampilkan formulir Permohonan Informasi PPID pada host MCP Apps. Tool ini hanya membuka tampilan dan tidak mengirim permohonan.",
    resourceUri: PPID_INFORMATION_FORM_APP_URI,
    resourceTitle: "Formulir Permohonan Informasi",
    html: PPID_INFORMATION_FORM_APP_HTML,
    app: informationApp,
    summary:
      "Formulir Permohonan Informasi siap diisi. Pengiriman tetap dilakukan warga melalui tombol Kirim setelah data dan berkas diperiksa.",
    metadata: formOpenMetadata({
      form: PPID_INFORMATION_FORM_METADATA as unknown as FormMetadata,
      policy: informationRequestDocumentPolicy,
      app: informationApp,
    }),
  });
  const objectionApp = buildAppMetadata({
    view: "form",
    skillUri: PPID_OBJECTION_SKILL_URI,
    openerTool: "ppid.open_objection_form",
    resourceUri: PPID_OBJECTION_FORM_APP_URI,
    operations: {
      validate: "ppid.validate_objection",
      submit: "ppid.create_objection",
      reconcile: "ppid.reconcile_information_request",
    },
    appTools: ["read_form_draft", "save_form_draft"],
  });
  registerUiApp({
    server,
    toolName: "ppid.open_objection_form",
    title: "Open Information Objection Form",
    description:
      "Tampilkan formulir Keberatan Informasi PPID pada host MCP Apps. Tool ini hanya membuka tampilan dan tidak mengirim keberatan.",
    resourceUri: PPID_OBJECTION_FORM_APP_URI,
    resourceTitle: "Formulir Keberatan Informasi",
    html: PPID_INFORMATION_FORM_APP_HTML,
    app: objectionApp,
    summary:
      "Formulir Keberatan Informasi siap diisi. Nomor permohonan induk dan jenis keberatan diperiksa sebelum pengiriman.",
    metadata: formOpenMetadata({
      form: PPID_OBJECTION_FORM_METADATA as unknown as FormMetadata,
      policy: objectionDocumentPolicy,
      app: objectionApp,
    }),
  });
  registerPpidTools(server, client, contracts);
  const publicInformationApp = buildAppMetadata({
    view: "search",
    skillUri: PPID_PUBLIC_INFORMATION_SKILL_URI,
    openerTool: "ppid.open_public_information",
    resourceUri: "ui://ppid/informasi-publik.html",
    operations: {
      search: "ppid.search_public_information",
      statistics: "ppid.get_service_statistics",
    },
    appTools: ["read_app_state"],
  });
  registerUiApp({
    server,
    toolName: "ppid.open_public_information",
    title: "Open Public Information",
    description:
      "Buka pencarian arsip informasi publik PPID pada host MCP Apps. Tool ini hanya membaca arsip yang tersedia.",
    resourceUri: "ui://ppid/informasi-publik.html",
    resourceTitle: "Informasi Publik PPID",
    html: SEARCH_APP_HTML,
    app: publicInformationApp,
    summary: "Pencarian arsip informasi publik PPID siap digunakan.",
  });
  const statusApp = buildAppMetadata({
    view: "status",
    skillUri: PPID_STATUS_SKILL_URI,
    openerTool: "ppid.open_status",
    resourceUri: "ui://ppid/status.html",
    operations: { status: "ppid.lookup_status" },
    appTools: ["read_app_state"],
  });
  registerUiApp({
    server,
    toolName: "ppid.open_status",
    title: "Open PPID Status",
    description:
      "Buka pelacakan status permohonan dan keberatan PPID. Tool ini hanya membaca status dari instansi.",
    resourceUri: "ui://ppid/status.html",
    resourceTitle: "Status PPID",
    html: STATUS_APP_HTML,
    app: statusApp,
    summary: "Pelacakan status PPID siap digunakan.",
  });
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
