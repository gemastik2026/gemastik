import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { LightRagClient } from "@/lib/lightrag/client";
import { deriveSessionWorkspaceKey, deriveSessionDocumentKey } from "@/lib/lightrag/keys";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type PurgeReport = {
  sessionsPurged: number;
  attachmentsCleaned: number;
  lightragDocsDeleted: number;
  storageFilesDeleted: number;
  errors: string[];
};

export async function deleteConversationAttachmentObjects(input: {
  conversationId: string;
}): Promise<void> {
  const db = createAdminSupabase();
  const { data, error } = await db
    .from("agent_attachments")
    .select("object_ref")
    .eq("conversation_id", input.conversationId);
  if (error || !data || data.length === 0) return;
  const refs = data
    .map((row) => row.object_ref as string)
    .filter((ref) => typeof ref === "string" && ref.length > 0);
  if (refs.length === 0) return;
  await db.storage.from("attachments").remove(refs);
}

export async function purgeExpiredSessionAttachments(input: {
  db: SupabaseClient<Database>;
  workspaceSecret: string;
  lightragClient: LightRagClient;
  now?: Date;
}): Promise<PurgeReport> {
  const { db, workspaceSecret, lightragClient } = input;
  const now = (input.now ?? new Date()).toISOString();
  const report: PurgeReport = {
    sessionsPurged: 0,
    attachmentsCleaned: 0,
    lightragDocsDeleted: 0,
    storageFilesDeleted: 0,
    errors: [],
  };

  const { data: expiredConversations, error: convError } = await db
    .from("agent_conversations")
    .select("id")
    .lt("expires_at", now);

  if (convError) {
    report.errors.push(`query expired conversations: ${convError.message}`);
    return report;
  }

  if (!expiredConversations?.length) return report;

  for (const conv of expiredConversations) {
    const conversationId = conv.id;
    const { data: attachments, error: attError } = await db
      .from("agent_attachments")
      .select("id,object_ref")
      .eq("conversation_id", conversationId);

    if (attError) {
      report.errors.push(`query attachments for ${conversationId}: ${attError.message}`);
      continue;
    }

    if (attachments) {
      for (const attachment of attachments) {
        try {
          const workspaceKey = deriveSessionWorkspaceKey({ secret: workspaceSecret, conversationId });
          const documentKey = deriveSessionDocumentKey({ secret: workspaceSecret, conversationId, attachmentId: attachment.id });
          await lightragClient.deleteDocument(workspaceKey, documentKey, `purge-${attachment.id}`);
          report.lightragDocsDeleted++;
        } catch (error) {
          report.errors.push(`delete LightRAG doc ${attachment.id}: ${error instanceof Error ? error.message : String(error)}`);
        }

        try {
          const paths: string[] = [];
          if (attachment.object_ref) paths.push(attachment.object_ref);
          if (paths.length > 0) {
            const { error: rmError } = await db.storage.from("attachments").remove(paths);
            if (rmError) report.errors.push(`remove storage ${paths.join(",")}: ${rmError.message}`);
            else report.storageFilesDeleted += paths.length;
          }
        } catch (error) {
          report.errors.push(`remove storage for ${attachment.id}: ${error instanceof Error ? error.message : String(error)}`);
        }

        try {
          const { data: artifacts } = await db
            .from("agent_attachment_artifacts")
            .select("encrypted_artifact_ref")
            .eq("attachment_id", attachment.id);
          if (artifacts?.length) {
            const artifactPaths = artifacts.map((a) => a.encrypted_artifact_ref).filter(Boolean);
            if (artifactPaths.length > 0) {
              const { error: artRmError } = await db.storage.from("agent-attachments").remove(artifactPaths);
              if (artRmError) report.errors.push(`remove artifact storage: ${artRmError.message}`);
              else report.storageFilesDeleted += artifactPaths.length;
            }
          }
        } catch (error) {
          report.errors.push(`cleanup artifacts for ${attachment.id}: ${error instanceof Error ? error.message : String(error)}`);
        }

        report.attachmentsCleaned++;
      }
    }

    try {
      const { error: delSensitiveError } = await db
        .from("agent_sensitive_values")
        .delete()
        .eq("conversation_id", conversationId);
      if (delSensitiveError) report.errors.push(`delete sensitive values for ${conversationId}: ${delSensitiveError.message}`);
    } catch (error) {
      report.errors.push(`delete sensitive values for ${conversationId}: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const { error: delConvError } = await db
        .from("agent_conversations")
        .delete()
        .eq("id", conversationId);
      if (delConvError) report.errors.push(`delete conversation ${conversationId}: ${delConvError.message}`);
    } catch (error) {
      report.errors.push(`delete conversation ${conversationId}: ${error instanceof Error ? error.message : String(error)}`);
    }

    report.sessionsPurged++;
  }

  try {
    await db.from("agent_events").delete().lt("expires_at", now);
  } catch (error) {
    report.errors.push(`delete expired events: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    await db.from("agent_rate_limits").delete().lt("window_started_at", new Date(Date.now() - 3_600_000).toISOString());
  } catch (error) {
    report.errors.push(`delete old rate limits: ${error instanceof Error ? error.message : String(error)}`);
  }

  return report;
}
