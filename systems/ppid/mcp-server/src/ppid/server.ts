import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CreateWithDocumentsInput,
  CreateObjectionInput,
  InformationRequestDraft,
  LookupInput,
  PpidClient,
  PublicInformationSearchInput,
  ReconcileInput,
} from "./client.js";
import { projectSafeStatus, assertSafeOutput } from "./projection.js";
import { PpidError, SAFE_ERROR_MESSAGES } from "./errors.js";
import type { PpidContractValidators } from "./contracts.js";
import { z } from "zod";

const draftSchema = z.object({
  nama_lengkap: z.string().min(1).max(255),
  nik: z.string().regex(/^\d{16}$/),
  alamat: z.string().min(1).max(5000),
  pekerjaan: z.string().min(1).max(255),
  no_telpon: z.string().regex(/^\d{8,15}$/),
  email: z.string().email().max(255),
  rincian_informasi: z.string().min(1).max(20000),
  tujuan_penggunaan: z.string().min(1).max(20000),
  cara_memperoleh: z.enum(["melihat_membaca", "mendengarkan", "salinan"]),
  cara_mendapatkan_salinan: z.enum(["ambil_langsung", "email", "pos", "kurir"]),
});

const documentAttachmentSchema = z.object({
  data: z.string().min(1).max(14_000_000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  filename: z.string().min(1).max(255).refine(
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

const lookupInputSchema = z.union([
  z.object({ ticket_number: z.string().min(1).max(50) }),
  z.object({ nik: z.string().regex(/^\d{16}$/) }),
]);

const objectionDraftSchema = z.object({
  nomor_permohonan: z.string().min(1).max(50),
  nama_lengkap: z.string().min(2).max(255),
  email: z.string().email().max(255),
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

const publicInformationSearchSchema = z.object({
  search: z.string().max(500).optional(),
  decision: z.enum(["all", "approved", "rejected"]).default("all"),
  page: z.number().int().min(1).default(1),
  page_size: z.number().int().min(1).max(50).default(10),
  year: z.string().regex(/^\d{4}$/).optional(),
});

const reconcileInputSchema = z.object({
  idempotency_key: z.string().uuid(),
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
    return result(contracts, toolName, {
      success: false,
      error: {
        code: "UPSTREAM_CONTRACT_INVALID",
        message: SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        retryable: false,
      },
    } as Record<string, unknown>, true);
  }
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
    structuredContent: envelope,
  };
}

function errorResult(contracts: PpidContractValidators, toolName: string, error: PpidError) {
  return result(contracts, toolName, {
    success: false,
    error: {
      code: error.code,
      message: SAFE_ERROR_MESSAGES[error.code],
      retryable: error.retryable,
    },
  }, true);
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
      description: "Panggil tool ini segera ketika field draf tersedia; jangan membalas bahwa validasi akan dilakukan. Tool memvalidasi draf tanpa mengirimkannya. Jika hasil valid=true, validasi sudah selesai: lanjutkan ke persiapan lampiran dan gate pengajuan sesuai skill.",
      inputSchema: draftSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, { signal }) => {
      try {
        const data = await client.validate(input as InformationRequestDraft, signal ?? new AbortController().signal);
        return result(contracts, "ppid.validate_information_request", { success: true, data: toRecord(data) });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.validate_information_request", err);
        }
        throw err;
      }
    },
  );

  server.registerTool(
    "ppid.create_information_request",
    {
      title: "Create Information Request",
      description: "Kirim permohonan informasi atas nama warga",
      inputSchema: draftSchema.extend({
        idempotency_key: z.string().uuid(),
        ktp: documentAttachmentSchema,
        tor: documentAttachmentSchema.optional(),
      }).shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        "gov.gemastik/documentPolicy": informationRequestDocumentPolicy,
      },
    },
    async (input, { signal }) => {
      try {
        const data = await client.createWithDocuments(
          input as CreateWithDocumentsInput,
          signal ?? new AbortController().signal,
        );
        return result(contracts, "ppid.create_information_request", { success: true, data: toRecord(data) });
      } catch (err) {
        if (err instanceof PpidError) {
          return errorResult(contracts, "ppid.create_information_request", err);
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
      inputSchema: objectionDraftSchema.extend({ idempotency_key: z.string().uuid() }).shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, { signal }) => {
      try {
        const data = await client.createObjection(input as CreateObjectionInput, signal ?? new AbortController().signal);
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
      description: "Periksa status permohonan informasi berdasarkan nomor tiket atau NIK",
      inputSchema: lookupInputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, { signal }) => {
      try {
        const data = await client.lookup(input as LookupInput, signal ?? new AbortController().signal);
        const safe = data.map(projectSafeStatus);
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
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, { signal }) => {
      try {
        const data = await client.searchPublicInformation(input as PublicInformationSearchInput, signal ?? new AbortController().signal);
        return result(contracts, "ppid.search_public_information", { success: true, data: toRecord(data) });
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
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_input, { signal }) => {
      try {
        const data = await client.getServiceStatistics(signal ?? new AbortController().signal);
        return result(contracts, "ppid.get_service_statistics", { success: true, data: toRecord(data) });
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
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, { signal }) => {
      try {
        const data = await client.reconcile(input as ReconcileInput, signal ?? new AbortController().signal);
        const safe = data.map(projectSafeStatus);
        return result(contracts, "ppid.reconcile_information_request", { success: true, data: toRecord(safe) });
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
    { capabilities: { tools: {} } },
  );
  registerPpidTools(server, client, contracts);
  return server;
}

export function createPpidServer(client: PpidClient) {
  return {
    async createServer() {
      return createPpidMcpServer(client, NOOP_CONTRACTS);
    },
    async readiness(signal: AbortSignal) {
      return client.ready(signal);
    },
  };
}
