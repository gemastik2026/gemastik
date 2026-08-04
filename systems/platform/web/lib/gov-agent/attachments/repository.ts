import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";
import type { AttachmentState } from "./contracts";

type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

function callAttachmentRpc(
  client: SupabaseClient<Database>,
  name: string,
  args: Record<string, unknown>,
): Promise<RpcResult> {
  const rpc = client.rpc.bind(client) as unknown as (rpcName: string, rpcArgs: Record<string, unknown>) => Promise<RpcResult>;
  return rpc(name, args);
}

export type AttachmentRecord = {
  conversationId: string;
  state: AttachmentState;
  objectRef: string | null;
  objectIv: string | null;
  objectAuthenticationTag: string | null;
  declaredMime: string;
  detectedMime: string | null;
  byteSize: number;
  safeFailureCode: string | null;
  checksum: string;
  displayName: string;
  expiresAt: string;
};

export type AttachmentArtifactRecord = {
  attachmentId: string;
  processingState: "pending" | "processing" | "ready" | "failed";
  parseJobKey: string | null;
  parserVersion: string | null;
  encryptedArtifactRef: string | null;
  artifactIv: string | null;
  artifactAuthenticationTag: string | null;
  safeFailureCode: string | null;
};

export type PreparedAttachment = {
  attachmentId: string;
  fieldKey: string;
  operation: string;
  reviewVersion: number;
  displayName: string;
  detectedMime: string;
  byteSize: number;
  checksum: string;
  lockedAt: string | null;
  lockedChecksum: string | null;
  invalidatedAt: string | null;
};

export type AttachmentRow = {
  id: string;
  conversation_id: string;
  display_name: string;
  declared_mime: string;
  detected_mime: string | null;
  byte_size: number;
  checksum: string;
  state: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  safe_failure_code: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
};

export interface AttachmentRepository {
  createAttachment(input: {
    id: string;
    conversationId: string;
    displayName: string;
    declaredMime: string;
    byteSize: number;
    checksum: string;
    objectRef: string;
    objectIv: string;
    objectAuthenticationTag: string;
    expiresAt: string;
  }): Promise<{ id: string }>;

  loadOwnedAttachment(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<AttachmentRecord | null>;

  updateAttachmentState(input: {
    attachmentId: string;
    state: AttachmentState;
    safeFailureCode?: string | null;
  }): Promise<void>;

  updateAttachment(input: {
    attachmentId: string;
    objectRef: string;
    objectIv: string;
    objectAuthenticationTag: string;
    checksum: string;
    detectedMime: string;
    byteSize: number;
    state: "ready";
  }): Promise<void>;

  deleteAttachment(input: {
    attachmentId: string;
    bindingHash: string;
  }): Promise<void>;

  touchSession(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<void>;

  enqueueJob(input: {
    attachmentId: string;
    jobKind: string;
    idempotencyKey: string;
  }): Promise<void>;

  lockReview(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }): Promise<void>;

  loadArtifact(attachmentId: string): Promise<AttachmentArtifactRecord | null>;

  replaceReview(input: {
    conversationId: string;
    operation: string;
    expectedReviewVersion: number;
    assignments: Array<{ attachmentId: string; fieldKey: string }>;
  }): Promise<number>;

  listPreparedAttachments(input: {
    conversationId: string;
    operation: string;
    reviewVersion?: number;
    lockedOnly?: boolean;
  }): Promise<PreparedAttachment[]>;

  hasUndeliveredLockedReview(input: {
    conversationId: string;
    attachmentId: string;
  }): Promise<boolean>;

  linkDelivery(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
    attachmentId: string;
    deliveryId: string;
  }): Promise<void>;

  invalidateReview(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }): Promise<void>;

  upsertPendingArtifact(input: {
    attachmentId: string;
    expiresAt: string;
  }): Promise<void>;

  completeArtifact(input: {
    attachmentId: string;
    parseJobKey: string;
    parserVersion: string;
    encryptedArtifactRef: string;
    artifactIv: string;
    artifactAuthenticationTag: string;
    locationSummary: string;
  }): Promise<void>;

  failArtifact(input: {
    attachmentId: string;
    safeFailureCode: string;
  }): Promise<void>;

  loadAttachmentLinks(input: {
    conversationId: string;
    reviewVersion?: number;
  }): Promise<Array<{
    id: string;
    attachmentId: string;
    fieldKey: string;
    operation: string;
    reviewVersion: number | null;
    checksum?: string;
  }>>;

  getCurrentReviewVersion(input: { conversationId: string; operation: string }): Promise<number>;

  loadDelivery(attachmentId: string, idempotencyKey: string): Promise<{
    id: string;
    attachmentId: string;
    operation: string;
    publishedVersionId: string;
    idempotencyKey: string;
    mode: string;
    outcome: string;
    createdAt: string;
  } | null>;

  saveDelivery(input: {
    attachmentId: string;
    operation: string;
    publishedVersionId: string;
    idempotencyKey: string;
    mode: string;
    outcome: string;
  }): Promise<string>;

  /** Field-keyed form attachments linked for an operation (document-policy gate input). */
  listLinkedFormAttachments(input: {
    conversationId: string;
    operation: string;
  }): Promise<Array<{ attachmentId: string; fieldKey: string }>>;
}

function adminClient(): SupabaseClient<Database> {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export class AttachmentRepositoryImpl implements AttachmentRepository {
  private client: SupabaseClient<Database>;

  constructor(client?: SupabaseClient<Database>) {
    this.client = client ?? adminClient();
  }

  async createAttachment(input: {
    id: string;
    conversationId: string;
    displayName: string;
    declaredMime: string;
    byteSize: number;
    checksum: string;
    objectRef: string;
    objectIv: string;
    objectAuthenticationTag: string;
    expiresAt: string;
  }): Promise<{ id: string }> {
    const { data, error } = await this.client
      .from("agent_attachments")
      .insert({
        id: input.id,
        conversation_id: input.conversationId,
        display_name: input.displayName,
        declared_mime: input.declaredMime,
        byte_size: input.byteSize,
        checksum: input.checksum,
        state: "uploading",
        object_ref: input.objectRef,
        object_iv: input.objectIv,
        object_authentication_tag: input.objectAuthenticationTag,
        expires_at: input.expiresAt,
      })
      .select("id")
      .single();

    if (error) throw error;
    return { id: data.id };
  }

  async loadOwnedAttachment(input: {
    conversationId: string;
    attachmentId: string;
    bindingHash: string;
  }): Promise<AttachmentRecord | null> {
    const { data: conv, error: convError } = await this.client
      .from("agent_conversations")
      .select("id")
      .eq("id", input.conversationId)
      .eq("binding_hash", input.bindingHash)
      .maybeSingle();

    if (convError || !conv) return null;

    const { data, error } = await this.client
      .from("agent_attachments")
      .select("*")
      .eq("id", input.attachmentId)
      .eq("conversation_id", input.conversationId)
      .maybeSingle();

    if (error || !data) return null;

    return {
      conversationId: data.conversation_id,
      state: data.state as AttachmentState,
      objectRef: data.object_ref,
      objectIv: data.object_iv,
      objectAuthenticationTag: data.object_authentication_tag,
      declaredMime: data.declared_mime,
      detectedMime: data.detected_mime,
      byteSize: data.byte_size,
      safeFailureCode: data.safe_failure_code,
      checksum: data.checksum,
      displayName: data.display_name,
      expiresAt: data.expires_at,
    };
  }

  async updateAttachmentState(input: {
    attachmentId: string;
    state: AttachmentState;
    safeFailureCode?: string | null;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachments")
      .update({
        state: input.state,
        ...(input.safeFailureCode !== undefined ? { safe_failure_code: input.safeFailureCode } : {}),
      })
      .eq("id", input.attachmentId);

    if (error) throw error;
  }

  async updateAttachment(input: {
    attachmentId: string;
    objectRef: string;
    objectIv: string;
    objectAuthenticationTag: string;
    checksum: string;
    detectedMime: string;
    byteSize: number;
    state: "ready";
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachments")
      .update({
        object_ref: input.objectRef,
        object_iv: input.objectIv,
        object_authentication_tag: input.objectAuthenticationTag,
        checksum: input.checksum,
        detected_mime: input.detectedMime,
        byte_size: input.byteSize,
        state: input.state,
      })
      .eq("id", input.attachmentId);

    if (error) throw error;
  }

  async deleteAttachment(input: {
    attachmentId: string;
    bindingHash: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachments")
      .delete()
      .eq("id", input.attachmentId);

    if (error) throw error;
  }

  async touchSession(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<void> {
    const { error } = await this.client.rpc("touch_agent_session", {
      conversation_id: input.conversationId,
      binding_hash: input.bindingHash,
    });
    if (error) throw error;
  }

  async enqueueJob(input: {
    attachmentId: string;
    jobKind: string;
    idempotencyKey: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_jobs")
      .insert({
        attachment_id: input.attachmentId,
        job_kind: input.jobKind,
        idempotency_key: input.idempotencyKey,
        status: "pending",
        attempt: 0,
      });

    if (error) throw error;
  }

  async lockReview(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }): Promise<void> {
    const { error } = await callAttachmentRpc(this.client, "lock_attachment_review", {
      p_conversation_id: input.conversationId,
      p_operation: input.operation,
      p_review_version: input.reviewVersion,
    });

    if (error) throw error;
  }

  async loadAttachmentLinks(input: {
    conversationId: string;
    reviewVersion?: number;
  }): Promise<Array<{
    id: string;
    attachmentId: string;
    fieldKey: string;
    operation: string;
    reviewVersion: number | null;
  }>> {
    let query = this.client
      .from("agent_attachment_links")
      .select("id, attachment_id, field_key, operation, review_version")
      .eq("conversation_id", input.conversationId);

    if (input.reviewVersion !== undefined) {
      query = query.eq("review_version", input.reviewVersion);
    }

    const { data, error } = await query;

    if (error) throw error;
    return (data ?? []).map((r) => ({
      id: r.id,
      attachmentId: r.attachment_id,
      fieldKey: r.field_key,
      operation: r.operation,
      reviewVersion: r.review_version,
    }));
  }

  async getCurrentReviewVersion(input: { conversationId: string; operation: string }): Promise<number> {
    const { data, error } = await this.client
      .from("agent_attachment_links")
      .select("review_version, attachment_id")
      .eq("conversation_id", input.conversationId)
      .eq("operation", input.operation)
      .order("review_version", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw error;
    return data?.review_version ?? 0;
  }

  async loadArtifact(attachmentId: string): Promise<AttachmentArtifactRecord | null> {
    const { data, error } = await this.client
      .from("agent_attachment_artifacts")
      .select(
        "attachment_id, processing_state, parse_job_key, parser_version, encrypted_artifact_ref, artifact_iv, artifact_authentication_tag, safe_failure_code",
      )
      .eq("attachment_id", attachmentId)
      .maybeSingle();

    if (error || !data) return null;
    return {
      attachmentId: data.attachment_id,
      processingState: data.processing_state as AttachmentArtifactRecord["processingState"],
      parseJobKey: data.parse_job_key,
      parserVersion: data.parser_version,
      encryptedArtifactRef: data.encrypted_artifact_ref,
      artifactIv: data.artifact_iv,
      artifactAuthenticationTag: data.artifact_authentication_tag,
      safeFailureCode: data.safe_failure_code,
    };
  }

  async replaceReview(input: {
    conversationId: string;
    operation: string;
    expectedReviewVersion: number;
    assignments: Array<{ attachmentId: string; fieldKey: string }>;
  }): Promise<number> {
    const { data, error } = await callAttachmentRpc(this.client, "replace_attachment_review", {
      p_conversation_id: input.conversationId,
      p_operation: input.operation,
      p_expected_review_version: input.expectedReviewVersion,
      p_assignments: input.assignments,
    });
    if (error) throw error;
    return typeof data === "number" ? data : Number(data);
  }

  async listPreparedAttachments(input: {
    conversationId: string;
    operation: string;
    reviewVersion?: number;
    lockedOnly?: boolean;
  }): Promise<PreparedAttachment[]> {
    let query = this.client
      .from("agent_attachment_links")
      .select(
        "attachment_id, field_key, operation, review_version, locked_at, locked_checksum, invalidated_at, agent_attachments!inner(conversation_id, state, display_name, declared_mime, detected_mime, byte_size, checksum)",
      )
      .eq("conversation_id", input.conversationId)
      .eq("operation", input.operation)
      .is("invalidated_at", null);

    if (input.reviewVersion !== undefined) {
      query = query.eq("review_version", input.reviewVersion);
    }
    if (input.lockedOnly) {
      query = query.not("locked_at", "is", null);
    }

    const { data, error } = await query;
    if (error) throw error;

    type PreparedAttachmentLinkRow = {
      attachment_id: string;
      field_key: string;
      operation: string;
      review_version: number;
      locked_at: string | null;
      locked_checksum: string | null;
      invalidated_at: string | null;
      agent_attachments: {
        state: string;
        display_name: string;
        declared_mime: string;
        detected_mime: string | null;
        byte_size: number;
        checksum: string;
      } | null;
    };
    const rows = (data ?? []) as unknown as PreparedAttachmentLinkRow[];
    return rows.flatMap((row) => {
        const attachment = row.agent_attachments;
        if (!attachment || (attachment.state !== "ready" && attachment.state !== "attached_to_form")) {
          return [];
        }
        return {
          attachmentId: row.attachment_id,
          fieldKey: row.field_key,
          operation: row.operation,
          reviewVersion: row.review_version,
          displayName: attachment.display_name,
          detectedMime: attachment.detected_mime ?? attachment.declared_mime,
          byteSize: attachment.byte_size,
          checksum: attachment.checksum,
          lockedAt: row.locked_at,
          lockedChecksum: row.locked_checksum,
          invalidatedAt: row.invalidated_at,
        };
      });
  }

  async hasUndeliveredLockedReview(input: {
    conversationId: string;
    attachmentId: string;
  }): Promise<boolean> {
    const { data, error } = await this.client
      .from("agent_attachment_links")
      .select("id")
      .eq("conversation_id", input.conversationId)
      .eq("attachment_id", input.attachmentId)
      .not("locked_at", "is", null)
      .is("invalidated_at", null)
      .is("delivery_id", null)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  }

  async linkDelivery(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
    attachmentId: string;
    deliveryId: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_links")
      .update({ delivery_id: input.deliveryId })
      .eq("conversation_id", input.conversationId)
      .eq("operation", input.operation)
      .eq("review_version", input.reviewVersion)
      .eq("attachment_id", input.attachmentId)
      .is("invalidated_at", null);
    if (error) throw error;
  }

  async invalidateReview(input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_links")
      .update({ invalidated_at: new Date().toISOString() })
      .eq("conversation_id", input.conversationId)
      .eq("operation", input.operation)
      .eq("review_version", input.reviewVersion)
      .is("invalidated_at", null);
    if (error) throw error;
  }

  async upsertPendingArtifact(input: {
    attachmentId: string;
    expiresAt: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_artifacts")
      .upsert({
        attachment_id: input.attachmentId,
        processing_state: "pending",
        expires_at: input.expiresAt,
      }, { onConflict: "attachment_id" });
    if (error) throw error;
  }

  async completeArtifact(input: {
    attachmentId: string;
    parseJobKey: string;
    parserVersion: string;
    encryptedArtifactRef: string;
    artifactIv: string;
    artifactAuthenticationTag: string;
    locationSummary: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_artifacts")
      .update({
        processing_state: "ready",
        parse_job_key: input.parseJobKey,
        parser_version: input.parserVersion,
        encrypted_artifact_ref: input.encryptedArtifactRef,
        artifact_iv: input.artifactIv,
        artifact_authentication_tag: input.artifactAuthenticationTag,
        location_summary: input.locationSummary,
        safe_failure_code: null,
      })
      .eq("attachment_id", input.attachmentId);
    if (error) throw error;
  }

  async failArtifact(input: {
    attachmentId: string;
    safeFailureCode: string;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_attachment_artifacts")
      .update({
        processing_state: "failed",
        safe_failure_code: input.safeFailureCode,
      })
      .eq("attachment_id", input.attachmentId);
    if (error) throw error;
  }

  async loadDelivery(attachmentId: string, idempotencyKey: string): Promise<{
    id: string;
    attachmentId: string;
    operation: string;
    publishedVersionId: string;
    idempotencyKey: string;
    mode: string;
    outcome: string;
    createdAt: string;
  } | null> {
    const { data, error } = await this.client
      .from("agent_attachment_deliveries")
      .select("*")
      .eq("attachment_id", attachmentId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (error || !data) return null;
    return {
      id: data.id,
      attachmentId: data.attachment_id,
      operation: data.operation,
      publishedVersionId: data.published_version_id,
      idempotencyKey: data.idempotency_key,
      mode: data.transfer_mode,
      outcome: data.status,
      createdAt: data.created_at,
    };
  }

  async listLinkedFormAttachments(input: {
    conversationId: string;
    operation: string;
  }): Promise<Array<{ attachmentId: string; fieldKey: string }>> {
    const prepared = await this.listPreparedAttachments({
      conversationId: input.conversationId,
      operation: input.operation,
    });
    return prepared.map(({ attachmentId, fieldKey }) => ({ attachmentId, fieldKey }));
  }

  async saveDelivery(input: {
    attachmentId: string;
    operation: string;
    publishedVersionId: string;
    idempotencyKey: string;
    mode: string;
    outcome: string;
  }): Promise<string> {
    const { data, error } = await this.client
      .from("agent_attachment_deliveries")
      .insert({
        attachment_id: input.attachmentId,
        operation: input.operation,
        published_version_id: input.publishedVersionId,
        idempotency_key: input.idempotencyKey,
        transfer_mode: input.mode,
        status: input.outcome,
        expires_at: new Date(Date.now() + 86_400_000 * 7).toISOString(),
      })
      .select("id")
      .single();

    if (error) throw error;
    return data.id;
  }
}
