import "server-only";
import { apiServerRequest } from "@/lib/api/server-request";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { assertKnowledgeAdminAccess } from "./access";
import {
  loadKnowledgeSpaceForResource,
  type KnowledgeAuthorizationContext,
  type KnowledgeSpace,
} from "./context";
import { knowledgeEditSchema, sourceIdSchema } from "./schema";
import { createKnowledgeSnapshot } from "./snapshots";
import { uploadThenTransactKnowledgeSnapshot } from "./editing";
import type { KnowledgeReviewDetail } from "./types";

type KnowledgeRpcArgs = Record<string, string | number | null>;

function contextRpcArgs(context: KnowledgeAuthorizationContext): KnowledgeRpcArgs {
  return {
    p_actor_id: context.actorId,
    p_portal: context.portal,
    p_context_institution_id: context.contextInstitutionId,
    p_context_institution_slug: context.contextInstitutionSlug,
  };
}

function reviewOriginalPath(context: KnowledgeAuthorizationContext, sourceId: string): string {
  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  return `${basePath}/${sourceId}/original`;
}

function sanitizedReviewError(error: unknown, fallback: string): Error {
  const message = error instanceof Error ? error.message.trim() : "";
  const safeCodes = new Set([
    "DRAFT_NOT_FOUND",
    "DRAFT_NOT_REVIEWABLE",
    "DRAFT_VERSION_CONFLICT",
    "KNOWLEDGE_DRAFT_STORAGE_PATH_INVALID",
    "KNOWLEDGE_PARSE_JOB_NOT_FOUND",
    "KNOWLEDGE_SOURCE_NOT_FOUND",
    "REVISION_ID_CONFLICT",
  ]);
  if (safeCodes.has(message) || /^VERSION_CONFLICT:\d+$/.test(message)) {
    return new Error(message);
  }
  return new Error(fallback);
}

type KnowledgeParsePreviewResponse = Omit<KnowledgeReviewDetail, "originalPreviewUrl">;

function knowledgeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/knowledge";
  if (!context.contextInstitutionSlug) throw new Error("Draft tidak ditemukan.");
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
}

export async function getKnowledgeReviewDetail(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
}): Promise<KnowledgeReviewDetail> {
  sourceIdSchema.parse(input.sourceId);
  const response = await apiServerRequest<KnowledgeParsePreviewResponse>(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/parse`,
  );
  if (response.status === 404) throw new Error("Draft tidak ditemukan.");
  if (!response.ok || !response.data) throw new Error("Hasil parsing tidak dapat dimuat.");
  return {
    ...response.data,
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
  const response = await apiServerRequest<{ newVersion: number }>(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/save`,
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
  const response = await apiServerRequest<{ markdown: string | null; version: number }>(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/reset`,
    { method: "POST", body: { draftId: input.draftId } },
  );
  if (!response.ok || !response.data) throw new Error("DRAFT_RESET_FAILED");
  return response.data;
}

export async function rejectKnowledgeDraft(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  draftId: string;
  errorCode?: string;
  errorMessage?: string;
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

export type ApproveKnowledgeDraftPorts = {
  assertAccess(input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    draftId: string;
  }): Promise<KnowledgeSpace>;
  readLinkage(input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    draftId: string;
  }): Promise<{
    revisionId: string | null;
    version: number;
    title: string;
  }>;
  upload(input: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: "text/markdown";
    upsert: false;
  }): Promise<void>;
  approve(input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    draftId: string;
    expectedVersion: number;
    revisionId: string;
    title: string;
    bucket: string;
    path: string;
    checksum: string;
  }): Promise<{ revision_id: string; edit_version: number; job_id: string }>;
  remove(input: { bucket: string; path: string }): Promise<void>;
  logCleanupFailure(input: {
    code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED";
    context: KnowledgeAuthorizationContext;
    sourceId: string;
    revisionId: string;
  }): Promise<void>;
};

type ApprovalRow = { revision_id: string; edit_version: number; job_id: string };

export function productionApprovalPorts(): ApproveKnowledgeDraftPorts {
  return {
    async assertAccess(input) {
      const { space } = await assertKnowledgeAdminAccess({
        context: input.context,
        sourceId: input.sourceId,
        requireActiveSource: true,
      });
      if (!space) throw new Error("Sumber tidak ditemukan.");
      return space;
    },
    async readLinkage(input) {
      const supabase = createAdminSupabase();
      const space = await loadKnowledgeSpaceForResource(
        { context: input.context, sourceId: input.sourceId },
        supabase,
      );
      const { data, error } = await supabase
        .from("knowledge_parse_drafts")
        .select("revision_id, version, knowledge_sources(title)")
        .eq("id", input.draftId)
        .eq("source_id", input.sourceId)
        .eq("knowledge_space_id", space.id)
        .maybeSingle();
      if (error || !data) throw new Error("DRAFT_NOT_FOUND");
      const source = data.knowledge_sources as { title: string } | null;
      return {
        revisionId: data.revision_id,
        version: data.version,
        title: source?.title ?? "",
      };
    },
    async upload(input) {
      const supabase = createAdminSupabase();
      const { error } = await supabase.storage.from(input.bucket).upload(input.path, input.bytes, {
        contentType: input.contentType,
        upsert: input.upsert,
      });
      if (error) throw new Error("SNAPSHOT_UPLOAD_FAILED");
    },
    async approve(input) {
      const supabase = createAdminSupabase();
      const rpc = supabase.rpc.bind(supabase) as unknown as (
        name: string,
        args: KnowledgeRpcArgs,
      ) => Promise<{
        data: ApprovalRow[] | null;
        error: { code?: string; message: string } | null;
      }>;
      const { data, error } = await rpc("approve_knowledge_parse_draft", {
        ...contextRpcArgs(input.context),
        p_source_id: input.sourceId,
        p_draft_id: input.draftId,
        p_expected_version: input.expectedVersion,
        p_revision_id: input.revisionId,
        p_title: input.title,
        p_bucket: input.bucket,
        p_path: input.path,
        p_checksum: input.checksum,
      });
      if (error) throw sanitizedReviewError(error, "DRAFT_APPROVE_FAILED");
      const row = data?.[0];
      if (!row) throw new Error("DRAFT_APPROVE_NO_RESULT");
      return { revision_id: row.revision_id, edit_version: row.edit_version, job_id: row.job_id };
    },
    async remove(input) {
      const supabase = createAdminSupabase();
      const { error } = await supabase.storage.from(input.bucket).remove([input.path]);
      if (error) throw new Error("SNAPSHOT_REMOVE_FAILED");
    },
    logCleanupFailure(input) {
      console.error(
        "[knowledge-snapshot]",
        input.code,
        input.context.portal,
        input.sourceId,
        input.revisionId,
      );
      return Promise.resolve();
    },
  };
}

export async function approveKnowledgeDraft(
  input: ApproveKnowledgeDraftInput,
  ports?: ApproveKnowledgeDraftPorts,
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

  if (!ports) {
    const response = await apiServerRequest<ApproveKnowledgeDraftResult>(
      `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/approve`,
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

  const space = await ports.assertAccess({
    context: input.context,
    sourceId: input.sourceId,
    draftId: input.draftId,
  });

  const linkage = await ports.readLinkage({
    context: input.context,
    sourceId: input.sourceId,
    draftId: input.draftId,
  });

  const parsed = knowledgeEditSchema.parse({
    title: linkage.title || "Draft",
    markdown: input.markdown,
  });
  const revisionId = linkage.revisionId ?? crypto.randomUUID();
  const snapshot = createKnowledgeSnapshot({
    space,
    sourceId: input.sourceId,
    revisionId,
    markdown: parsed.markdown,
  });

  return uploadThenTransactKnowledgeSnapshot(
    {
      context: input.context,
      sourceId: input.sourceId,
      snapshot,
      async transact(current) {
        const saved = await ports.approve({
          context: input.context,
          sourceId: input.sourceId,
          draftId: input.draftId,
          expectedVersion: input.expectedVersion,
          revisionId: current.revisionId,
          title: linkage.title,
          bucket: current.bucket,
          path: current.path,
          checksum: current.checksum,
        });
        return {
          revisionId: saved.revision_id,
          editVersion: saved.edit_version,
          jobId: saved.job_id,
          status: "indexing" as const,
          checksum: current.checksum,
        };
      },
    },
    ports,
  );
}

export async function reparseKnowledgeSource(input: {
  context: KnowledgeAuthorizationContext;
  sourceId: string;
  contentChecksum: string;
}): Promise<{ draftId: string; jobId: string }> {
  sourceIdSchema.parse(input.sourceId);
  const response = await apiServerRequest<{ draftId: string; jobId: string }>(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/reparse`,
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
  const response = await apiServerRequest<{ jobId: string }>(
    `${knowledgeApiBasePath(input.context)}/${encodeURIComponent(input.sourceId)}/draft/retry`,
    { method: "POST", body: {} },
  );
  if (!response.ok || !response.data) throw new Error("RETRY_PARSE_FAILED");
  return response.data;
}
