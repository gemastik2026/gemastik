import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import {
  knowledgeApproveResultSchema,
  knowledgeDraftResetSchema,
  knowledgeDraftResultSchema,
  knowledgeNewVersionSchema,
  knowledgeParsePreviewSchema,
  knowledgeRetryResultSchema,
} from "./api-schemas";
import { sourceIdSchema } from "./schema";
import type { KnowledgeAuthorizationContext } from "./context";
import type { KnowledgeReviewDetail } from "./types";

function knowledgeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/knowledge";
  if (!context.contextInstitutionSlug) throw new Error("Draft tidak ditemukan.");
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
}

function reviewOriginalPath(context: KnowledgeAuthorizationContext, sourceId: string): string {
  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  return `${basePath}/${sourceId}/original`;
}

export async function getKnowledgeReviewDetail(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
}): Promise<KnowledgeReviewDetail> {
  sourceIdSchema.parse(input.sourceId);
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/parse`,
    knowledgeParsePreviewSchema,
  );
  if (response.status === 404) throw new Error("Draft tidak ditemukan.");
  if (!response.ok || !response.data) throw new Error("Hasil parsing tidak dapat dimuat.");
  return {
    ...requiredValue(response.data),
    originalPreviewUrl: reviewOriginalPath(input.context, input.sourceId),
  };
}

export async function saveKnowledgeDraft(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  draftId: string;
  markdown: string;
  expectedVersion: number;
}): Promise<{ newVersion: number }> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const normalized = input.markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (new TextEncoder().encode(normalized).byteLength > 20_971_520) {
    throw new Error("Markdown terlalu besar.");
  }
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/save`,
    knowledgeNewVersionSchema,
    {
      method: "POST",
      body: {
        draftId: input.draftId,
        markdown: normalized,
        expectedVersion: input.expectedVersion,
      },
    },
  );
  if (!response.ok || !response.data) throw new Error("DRAFT_SAVE_FAILED");
  return response.data;
}

export async function resetKnowledgeDraft(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  draftId: string;
}): Promise<{ markdown: string | null; version: number }> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/reset`,
    knowledgeDraftResetSchema,
    { method: "POST", body: { draftId: input.draftId } },
  );
  if (!response.ok || !response.data) throw new Error("DRAFT_RESET_FAILED");
  return response.data;
}

export async function rejectKnowledgeDraft(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  draftId: string;
}): Promise<void> {
  sourceIdSchema.parse(input.sourceId);
  sourceIdSchema.parse(input.draftId);
  const response = await apiServerRequest(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/reject`,
    { method: "POST", body: { draftId: input.draftId } },
  );
  if (!response.ok) throw new Error("DRAFT_REJECT_FAILED");
}

export type ApproveKnowledgeDraftInput = {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  draftId: string;
  expectedVersion: number;
  markdown: string;
};

export type ApproveKnowledgeDraftResult = {
  revisionId: string;
  editVersion: number;
  jobId: string;
  status: "indexing";
  checksum: string;
};

export async function approveKnowledgeDraft(
  input: ApproveKnowledgeDraftInput,
): Promise<ApproveKnowledgeDraftResult> {
  try {
    sourceIdSchema.parse(input.sourceId);
    sourceIdSchema.parse(input.draftId);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new Error("VALIDATION");
    }
  } catch {
    throw new Error("Data yang dikirim tidak valid.");
  }

  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/approve`,
    knowledgeApproveResultSchema,
    {
      method: "POST",
      body: {
        draftId: input.draftId,
        expectedVersion: input.expectedVersion,
        markdown: input.markdown,
      },
    },
  );
  if (!response.ok || !response.data) throw new Error("DRAFT_APPROVE_FAILED");
  return response.data;
}

export async function reparseKnowledgeSource(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  contentChecksum: string;
}): Promise<{ draftId: string; jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/reparse`,
    knowledgeDraftResultSchema,
    { method: "POST", body: { contentChecksum: input.contentChecksum } },
  );
  if (!response.ok || !response.data) throw new Error("REPARSE_FAILED");
  return response.data;
}

export async function retryKnowledgeParse(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
}): Promise<{ jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const response = await apiServerRequestData(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/retry`,
    knowledgeRetryResultSchema,
    { method: "POST", body: {} },
  );
  if (!response.ok || !response.data) throw new Error("RETRY_PARSE_FAILED");
  return response.data;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
