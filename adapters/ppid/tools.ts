import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { normalizeApplicationDraft, PpidIdempotencyConflictError, type PpidRepository } from "./repository";
import type { ApplicationDraft } from "./types";

const draftSchema = {
  applicantName: z.string(),
  email: z.string(),
  informationRequested: z.string(),
  purpose: z.string(),
};

function missingFields(draft: ApplicationDraft) {
  return (Object.entries(draft) as Array<[keyof ApplicationDraft, string]>)
    .filter(([, value]) => value.length === 0)
    .map(([field]) => field);
}

function result(structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

export function registerPpidTools(server: McpServer, repository: PpidRepository) {
  server.registerTool("validate_application_draft", {
    description: "Validate and normalize a PPID test application draft without saving it.",
    inputSchema: draftSchema,
  }, (draft) => {
    const normalizedDraft = normalizeApplicationDraft(draft);
    const missing = missingFields(normalizedDraft);
    return result({ valid: missing.length === 0, missingFields: missing, normalizedDraft });
  });

  server.registerTool("create_test_application", {
    description: "Create a local PPID test application using an idempotency key.",
    inputSchema: { ...draftSchema, idempotencyKey: z.string().uuid() },
  }, async ({ idempotencyKey, ...draft }) => {
    const normalizedDraft = normalizeApplicationDraft(draft);
    const missing = missingFields(normalizedDraft);
    if (missing.length > 0) {
      return result({ status: "rejected", missingFields: missing });
    }

    try {
      const created = await repository.createWithResult(normalizedDraft, idempotencyKey);
      return result({ status: "submitted", reference: created.application.reference, duplicate: created.duplicate });
    } catch (error) {
      if (error instanceof PpidIdempotencyConflictError) {
        throw new McpError(ErrorCode.InvalidParams, "IDEMPOTENCY_CONFLICT");
      }
      throw new McpError(ErrorCode.InternalError, "PPID adapter operation failed");
    }
  });

  server.registerTool("get_test_application_status", {
    description: "Retrieve the explicit status for a local PPID test application.",
    inputSchema: { reference: z.string() },
  }, async ({ reference }) => {
    try {
      const application = await repository.get(reference);
      if ("status" in application && application.status === "not_found") {
        return result({ status: "not_found" });
      }
      return result({ status: "found", applicationStatus: application.status, updatedAt: application.updatedAt });
    } catch {
      throw new McpError(ErrorCode.InternalError, "PPID adapter operation failed");
    }
  });
}
