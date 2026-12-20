import { ProtocolErrorCode, ProtocolError } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  normalizeApplicationDraft,
  normalizeInformationRequestDraft,
  PpidIdempotencyConflictError,
  type PpidRepository,
} from "./repository.js";
import type { ApplicationDraft, PermohonanInfo } from "./types.js";

export type FaultConfig = {
  rateLimitAfter?: number | undefined;
  unavailable?: boolean | undefined;
  delayMs?: number | undefined;
  malformed?: boolean | undefined;
  mutationTimeout?: boolean | undefined;
  inconsistentReconciliation?: boolean | undefined;
};

type TextContent = { type: "text"; text: string };

function textContent(text: string): TextContent {
  return { type: "text", text };
}

const draftSchema = z.object({
  applicantName: z.string(),
  email: z.string(),
  informationRequested: z.string(),
  purpose: z.string(),
});

function missingFields(draft: ApplicationDraft) {
  const fields: Array<keyof ApplicationDraft> = [
    "applicantName",
    "email",
    "informationRequested",
    "purpose",
  ];
  return fields.filter((field) => draft[field].length === 0);
}

function result(structuredContent: Record<string, unknown>) {
  return {
    content: [textContent(JSON.stringify(structuredContent))],
    structuredContent,
  };
}

function okEnvelope(data: unknown) {
  const structuredContent: { ok: true; data: unknown } = { ok: true, data };
  return {
    content: [textContent(JSON.stringify(structuredContent))],
    structuredContent,
  };
}

function errorEnvelope(code: string, message: string, retryable: boolean) {
  const structuredContent: {
    ok: false;
    error: { code: string; message: string; retryable: boolean };
  } = { ok: false, error: { code, message, retryable } };
  return {
    content: [textContent(JSON.stringify(structuredContent))],
    isError: true,
    structuredContent,
  };
}

const infoRequestSchema = z.object({
  nama_lengkap: z.string(),
  nik: z.string(),
  alamat: z.string(),
  pekerjaan: z.string(),
  no_telpon: z.string(),
  email: z.string(),
  rincian_informasi: z.string(),
  tujuan_penggunaan: z.string(),
  cara_memperoleh: z.string(),
  cara_mendapatkan_salinan: z.string(),
});

function missingFieldsInfoRequest(draft: {
  nama_lengkap: string;
  nik: string;
  alamat: string;
  pekerjaan: string;
  no_telpon: string;
  email: string;
  rincian_informasi: string;
  tujuan_penggunaan: string;
  cara_memperoleh: string;
  cara_mendapatkan_salinan: string;
}) {
  const fields: Array<keyof typeof draft> = [
    "nama_lengkap",
    "nik",
    "alamat",
    "pekerjaan",
    "no_telpon",
    "email",
    "rincian_informasi",
    "tujuan_penggunaan",
    "cara_memperoleh",
    "cara_mendapatkan_salinan",
  ];
  return fields.filter((field) => draft[field].length === 0);
}

let _faultCallCount = 0;

const _faultDelay = (ms?: number) =>
  ms ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

const _checkFaults = (faults?: FaultConfig): ReturnType<typeof errorEnvelope> | null => {
  if (faults?.unavailable) {
    return errorEnvelope("STATUS_TEMPORARILY_UNAVAILABLE", "Service temporarily unavailable", true);
  }
  if (faults?.rateLimitAfter) {
    _faultCallCount++;
    if (_faultCallCount > faults.rateLimitAfter) {
      return errorEnvelope("RATE_LIMITED", "Rate limit exceeded", true);
    }
  }
  return null;
};

export function registerPpidTools(
  server: McpServer,
  repository: PpidRepository,
  faults?: FaultConfig,
) {
  server.registerTool(
    "validate_application_draft",
    {
      description: "Validate and normalize a PPID test application draft without saving it.",
      inputSchema: draftSchema,
    },
    (draft) => {
      const normalizedDraft = normalizeApplicationDraft(draft);
      const missing = missingFields(normalizedDraft);
      return result({ valid: missing.length === 0, missingFields: missing, normalizedDraft });
    },
  );

  server.registerTool(
    "create_test_application",
    {
      description: "Create a local PPID test application using an idempotency key.",
      inputSchema: draftSchema.extend({ idempotencyKey: z.uuid() }),
    },
    async ({ idempotencyKey, ...draft }) => {
      const normalizedDraft = normalizeApplicationDraft(draft);
      const missing = missingFields(normalizedDraft);
      if (missing.length > 0) {
        return result({ status: "rejected", missingFields: missing });
      }

      try {
        const created = await repository.createWithResult(normalizedDraft, idempotencyKey);
        return result({
          status: "submitted",
          reference: created.application.reference,
          duplicate: created.duplicate,
        });
      } catch (error) {
        if (error instanceof PpidIdempotencyConflictError) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "IDEMPOTENCY_CONFLICT");
        }
        throw new ProtocolError(ProtocolErrorCode.InternalError, "PPID adapter operation failed");
      }
    },
  );

  server.registerTool(
    "get_test_application_status",
    {
      description: "Retrieve the explicit status for a local PPID test application.",
      inputSchema: z.object({ reference: z.string() }),
    },
    async ({ reference }) => {
      try {
        const application = await repository.get(reference);
        if ("status" in application && application.status === "not_found") {
          return result({ status: "not_found" });
        }
        return result({
          status: "found",
          applicationStatus: application.status,
          updatedAt: application.updatedAt,
        });
      } catch {
        throw new ProtocolError(ProtocolErrorCode.InternalError, "PPID adapter operation failed");
      }
    },
  );

  server.registerTool(
    "ppid.validate_information_request",
    {
      description:
        "Validate an information request draft without saving it. Returns list of missing or invalid fields.",
      inputSchema: infoRequestSchema,
    },
    async (draft) => {
      await _faultDelay(faults?.delayMs);
      const faulted = _checkFaults(faults);
      if (faulted) return faulted;
      const normalizedDraft = normalizeInformationRequestDraft(draft);
      const missing = missingFieldsInfoRequest(normalizedDraft);
      const valid = missing.length === 0;
      if (faults?.malformed) {
        return okEnvelope({ valid, missing_fields: missing, nik: "1234567890123456" });
      }
      return okEnvelope({ valid, missing_fields: missing });
    },
  );

  server.registerTool(
    "ppid.create_information_request",
    {
      description: "Create an information request with idempotency.",
      inputSchema: infoRequestSchema.extend({ idempotency_key: z.uuid() }),
    },
    async ({ idempotency_key, ...draft }) => {
      await _faultDelay(faults?.delayMs);
      const faulted = _checkFaults(faults);
      if (faulted) return faulted;
      if (faults?.mutationTimeout) {
        return errorEnvelope(
          "MUTATION_RESULT_UNKNOWN",
          "Mutation result unknown after timeout",
          false,
        );
      }
      const normalizedDraft = normalizeInformationRequestDraft(draft);
      const missing = missingFieldsInfoRequest(normalizedDraft);
      if (missing.length > 0) {
        return okEnvelope({ status: "unknown", ticket_number: "" });
      }

      try {
        const result = await repository.createPermohonan(normalizedDraft, idempotency_key);
        if (faults?.inconsistentReconciliation) {
          return okEnvelope({
            status: result.duplicate ? "duplicate" : "submitted",
            ticket_number: "MISMATCH-" + result.permohonan.ticket_number,
          });
        }
        return okEnvelope({
          status: result.duplicate ? "duplicate" : "submitted",
          ticket_number: result.permohonan.ticket_number,
        });
      } catch (error) {
        if (error instanceof PpidIdempotencyConflictError) {
          return errorEnvelope(
            "IDEMPOTENCY_CONFLICT",
            "Idempotency key reused with different input",
            false,
          );
        }
        return errorEnvelope("TEMPORARY_FAILURE", "Create failed", true);
      }
    },
  );

  server.registerTool(
    "ppid.lookup_status",
    {
      description:
        "Look up the status of an information request by ticket number or NIK with page-based history. Output never contains NIK.",
      inputSchema: z.union([
        z.object({ ticket_number: z.string().min(1).max(50) }).strict(),
        z
          .object({
            nik: z.string().regex(/^\d{16}$/),
            page: z.number().int().min(1).default(1),
            page_size: z.number().int().min(1).max(10).default(5),
          })
          .strict(),
      ]),
    },
    async (input) => {
      const ticketNumber = "ticket_number" in input ? input.ticket_number : undefined;
      const nik = "nik" in input ? input.nik : undefined;
      const page = "page" in input ? input.page : 1;
      const pageSize = "page_size" in input ? input.page_size : 5;
      await _faultDelay(faults?.delayMs);
      const faulted = _checkFaults(faults);
      if (faulted) return faulted;
      if (!ticketNumber && !nik) {
        return errorEnvelope("INVALID_INPUT", "Either ticket_number or nik is required", false);
      }
      try {
        const results = await repository.lookupStatus(ticketNumber, nik);
        const effectivePage = ticketNumber ? 1 : page;
        const effectivePageSize = ticketNumber ? 1 : pageSize;
        const totalItems = results.length;
        const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / effectivePageSize);
        const items = results.slice(
          (effectivePage - 1) * effectivePageSize,
          effectivePage * effectivePageSize,
        );
        if (faults?.malformed) {
          const leaked = items.map((r: PermohonanInfo) => ({ ...r, nik: "1234567890123456" }));
          return okEnvelope({
            items: leaked,
            page: effectivePage,
            page_size: effectivePageSize,
            total_items: totalItems,
            total_pages: totalPages,
          });
        }
        return okEnvelope({
          items,
          page: effectivePage,
          page_size: effectivePageSize,
          total_items: totalItems,
          total_pages: totalPages,
        });
      } catch {
        return errorEnvelope("TEMPORARY_FAILURE", "Lookup failed", true);
      }
    },
  );

  server.registerTool(
    "ppid.reconcile_information_request",
    {
      description: "Reconciliation read after a mutation timeout to determine actual status.",
      inputSchema: z.object({ ticket_number: z.string() }),
    },
    async ({ ticket_number }) => {
      await _faultDelay(faults?.delayMs);
      const faulted = _checkFaults(faults);
      if (faulted) return faulted;
      if (faults?.mutationTimeout) {
        return errorEnvelope(
          "MUTATION_RESULT_UNKNOWN",
          "Reconciliation cannot determine final state",
          false,
        );
      }
      if (faults?.inconsistentReconciliation) {
        return errorEnvelope(
          "MUTATION_RESULT_UNKNOWN",
          "Reconciliation returned contradictory data",
          false,
        );
      }
      try {
        const record = await repository.reconcile(ticket_number);
        const data = record
          ? [
              {
                ticket_number: record.ticket_number,
                rincian_informasi: record.rincian_informasi,
                status: record.status,
                created_at: record.created_at,
                processed_at: record.processed_at,
                admin_response: record.admin_response,
                rejection_reason: record.rejection_reason,
              },
            ]
          : [];
        if (faults?.malformed) {
          return okEnvelope(data.map((d) => ({ ...d, nik: "1234567890123456" })));
        }
        return okEnvelope(data);
      } catch {
        return errorEnvelope("TEMPORARY_FAILURE", "Reconciliation failed", true);
      }
    },
  );
}
