import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type PurgeReport = {
  sessionsPurged: number;
  attachmentsCleaned: number;
  storageFilesDeleted: number;
  errors: string[];
};

export async function deleteConversationAttachmentObjects(input: {
  conversationId: string;
}): Promise<void> {
  const db = createAdminSupabase();
  const { data, error } = await db
    .from("agent_attachments")
    .select("id,object_ref")
    .eq("conversation_id", input.conversationId);
  if (error) throw error;
  if (data.length === 0) return;
  const attachmentIds = data.map((row) => row.id);
  const { data: artifacts, error: artifactError } = await db
    .from("agent_attachment_artifacts")
    .select("encrypted_artifact_ref")
    .in("attachment_id", attachmentIds);
  if (artifactError) throw artifactError;
  const refs = [
    ...data.map((row) => row.object_ref).filter((ref) => typeof ref === "string" && ref.length > 0),
    ...artifacts
      .map((row) => row.encrypted_artifact_ref)
      .filter((ref): ref is string => typeof ref === "string" && ref.length > 0),
  ];
  if (refs.length === 0) return;
  const { error: removeError } = await db.storage.from("attachments").remove(refs);
  if (removeError) throw removeError;
}

export async function purgeExpiredSessionAttachments(input: {
  db: SupabaseClient<Database>;
  now?: Date;
}): Promise<PurgeReport> {
  const { db } = input;
  const now = (input.now ?? new Date()).toISOString();
  const report: PurgeReport = {
    sessionsPurged: 0,
    attachmentsCleaned: 0,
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

  if (!expiredConversations.length) return report;

  for (const conv of expiredConversations) {
    const conversationId = conv.id;
    const { data: attachments, error: attError } = await db
      .from("agent_attachments")
      .select("id,object_ref")
      .eq("conversation_id", conversationId);

    if (attError) {
      report.errors.push(`query attachments for ${conversationId}: ${attError.message}`);
      throw attError;
    }

    const attachmentRows = attachments;
    const { data: artifacts, error: artifactError } =
      attachmentRows.length > 0
        ? await db
            .from("agent_attachment_artifacts")
            .select("attachment_id,encrypted_artifact_ref")
            .in(
              "attachment_id",
              attachmentRows.map((attachment) => attachment.id),
            )
        : { data: [], error: null };
    if (artifactError) {
      const message = `query artifacts for ${conversationId}: ${artifactError.message}`;
      report.errors.push(message);
      throw artifactError;
    }
    const storageRefs = [
      ...attachmentRows.flatMap((attachment) =>
        attachment.object_ref ? [attachment.object_ref] : [],
      ),
      ...artifacts.flatMap((artifact) =>
        artifact.encrypted_artifact_ref ? [artifact.encrypted_artifact_ref] : [],
      ),
    ];
    if (storageRefs.length > 0) {
      try {
        const { error: rmError } = await db.storage.from("attachments").remove(storageRefs);
        if (rmError) {
          const message = `remove storage ${storageRefs.join(",")}: ${rmError.message}`;
          report.errors.push(message);
          throw rmError;
        }
        report.storageFilesDeleted += storageRefs.length;
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "message" in error &&
          typeof (error as { message?: unknown }).message === "string"
        ) {
          throw error;
        }
        const message = `remove storage for ${conversationId}: ${error instanceof Error ? error.message : String(error)}`;
        report.errors.push(message);
        throw error;
      }
    }
    report.attachmentsCleaned += attachmentRows.length;

    try {
      const { error: delSensitiveError } = await (
        db.from as unknown as (table: string) => {
          delete(): {
            eq(column: string, value: string): Promise<{ error: { message: string } | null }>;
          };
        }
      )("agent_sensitive_values")
        .delete()
        .eq("conversation_id", conversationId);
      if (delSensitiveError)
        report.errors.push(
          `delete sensitive values for ${conversationId}: ${delSensitiveError.message}`,
        );
    } catch (error) {
      report.errors.push(
        `delete sensitive values for ${conversationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      const { error: delConvError } = await db
        .from("agent_conversations")
        .delete()
        .eq("id", conversationId);
      if (delConvError)
        report.errors.push(`delete conversation ${conversationId}: ${delConvError.message}`);
    } catch (error) {
      report.errors.push(
        `delete conversation ${conversationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    report.sessionsPurged++;
  }

  try {
    await db.from("agent_events").delete().lt("expires_at", now);
  } catch (error) {
    report.errors.push(
      `delete expired events: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  try {
    await db
      .from("agent_rate_limits")
      .delete()
      .lt("window_started_at", new Date(Date.now() - 3_600_000).toISOString());
  } catch (error) {
    report.errors.push(
      `delete old rate limits: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return report;
}
