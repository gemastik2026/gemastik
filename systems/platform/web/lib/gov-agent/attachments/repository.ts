import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";
import type { AttachmentState } from "./contracts";

export type AttachmentRecord = {
  conversationId: string;
  state: AttachmentState;
  objectRef: string | null;
  declaredMime?: string;
  byteSize?: number;
  safeFailureCode?: string | null;
  checksum?: string;
  displayName?: string;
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

  saveReviewLinks(input: {
    conversationId: string;
    fieldKey: string;
    operation: string;
    attachmentIds: string[];
    reviewVersion: number;
  }): Promise<void>;

  lockReview(input: {
    conversationId: string;
    reviewVersion: number;
    attachments: Array<{ id: string; checksum: string; fieldKey: string }>;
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

  getCurrentReviewVersion(conversationId: string): Promise<number>;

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
      declaredMime: data.declared_mime,
      byteSize: data.byte_size,
      safeFailureCode: data.safe_failure_code,
      checksum: data.checksum,
      displayName: data.display_name,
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
        state: "processing",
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

  async saveReviewLinks(input: {
    conversationId: string;
    fieldKey: string;
    operation: string;
    attachmentIds: string[];
    reviewVersion: number;
  }): Promise<void> {
    const rows = input.attachmentIds.map((attachmentId) => ({
      attachment_id: attachmentId,
      field_key: input.fieldKey,
      operation: input.operation,
      review_version: input.reviewVersion,
    }));

    const { error } = await this.client
      .from("agent_attachment_links")
      .upsert(rows, { onConflict: "attachment_id,operation" });

    if (error) throw error;
  }

  async lockReview(input: {
    conversationId: string;
    reviewVersion: number;
    attachments: Array<{ id: string; checksum: string; fieldKey: string }>;
  }): Promise<void> {
    const { error } = await (this.client.rpc as any)("lock_attachment_review", {
      p_conversation_id: input.conversationId,
      p_review_version: input.reviewVersion,
      p_attachments: input.attachments,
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
      .select("id, attachment_id, field_key, operation, review_version");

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

  async getCurrentReviewVersion(conversationId: string): Promise<number> {
    const { data, error } = await this.client
      .from("agent_attachment_links")
      .select("review_version, attachment_id")
      .order("review_version", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) throw error;
    return data?.review_version ?? 0;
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
    const { data, error } = await this.client
      .from("agent_attachment_links")
      .select("attachment_id, field_key, agent_attachments!inner(conversation_id, state)")
      .eq("operation", input.operation)
      .eq("agent_attachments.conversation_id", input.conversationId)
      .eq("agent_attachments.state", "ready");
    if (error) return [];
    return (data ?? [])
      .filter((row) => typeof row.field_key === "string" && row.field_key.length > 0)
      .map((row) => ({ attachmentId: row.attachment_id as string, fieldKey: row.field_key as string }));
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
