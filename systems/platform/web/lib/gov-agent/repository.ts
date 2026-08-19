import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database, Json } from "@/lib/supabase/database.types";
import {
  gateStateSchema,
  skillActivationStateSchema,
  type SkillActivationState,
  type ConversationView,
  type GateState,
  type PublicWorkflowState,
} from "./contracts";
import { type NewSafeMessage, type SafeAuditEvent } from "./turn-runner";
import {
  NATIVE_IMAGE_MIMES,
  PARSEABLE_DOCUMENT_MIMES,
} from "./attachments/service";

export interface ConversationRecord {
  id: string;
  institutionId: string | null;
  agentId: string;
  publicState: string;
  version: number;
  expiresAt: string;
  sessionStatus: string;
}

export interface PersistedTurn {
  id: string;
  conversationId: string;
  idempotencyKey: string;
  requestHash: string;
  status: string;
  finalState: string | null;
  finalVersion: number | null;
  messageId: string | null;
  safeErrorCode: string | null;
}

export interface StoredSnapshot {
  gateState: GateState;
  runState: string | null;
  skillState: SkillActivationState;
  conversationVersion: number;
}

// The workflow uses descriptive action names, while the persisted audit table
// deliberately accepts a small, stable taxonomy. Keep that translation at the
// repository boundary so a valid conversation can never fail to commit merely
// because a new workflow action is introduced.

export interface GovAgentRepository {
  createConversation(input: {
    bindingHash: string;
    institutionId: string;
    agentId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: 0 }>;

  resumeOrCreateConversation(input: {
    bindingHash: string;
    institutionId: string;
    agentId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: number; sessionStatus: string; createdAt: string }>;

  loadOwnedConversation(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<ConversationRecord | null>;

  loadOwnedConversationByBinding(bindingHash: string): Promise<ConversationRecord | null>;

  loadView(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<ConversationView | null>;

  beginTurn(input: {
    conversationId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<
    | { kind: "started"; turnId: string; conversation: ConversationRecord }
    | { kind: "existing"; turn: PersistedTurn }
    | { kind: "conflict"; actualVersion: number }
    | { kind: "idempotency_conflict" }
  >;

  loadSnapshot(conversationId: string): Promise<StoredSnapshot | null>;

  commitBoundary(input: {
    conversationId: string;
    turnId: string;
    expectedVersion: number;
    state: PublicWorkflowState;
    gateState: GateState;
    runState: string | null;
    skillState?: SkillActivationState;
    messages: NewSafeMessage[];
    event: SafeAuditEvent;
  }): Promise<{ version: number; messageIds: string[] }>;

  listCommittedMessages(input: {
    conversationId: string;
    limit: number;
  }): Promise<Array<{ id: string; role: "user" | "assistant"; content: string }>>;

  finishTurn(input: {
    turnId: string;
    status: "completed" | "failed" | "unknown";
    finalState: PublicWorkflowState;
    finalVersion: number;
    messageId: string | null;
    safeErrorCode: string | null;
  }): Promise<void>;

  touchSession(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<void>;

  requestCleanup(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<void>;

  deleteConversation(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<boolean>;
}

function adminClient(): SupabaseClient<Database> {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

type LooseDatabaseError = { message: string; code?: string };
type LooseDatabaseResult<T> = { data: T; error: LooseDatabaseError | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  insert(values: Record<string, unknown>): LooseQuery;
  update(values: Record<string, unknown>): LooseQuery;
  upsert(values: Record<string, unknown>, options?: { onConflict?: string }): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  order(column: string, options: { ascending: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  maybeSingle<T = unknown>(): Promise<LooseDatabaseResult<T | null>>;
  single<T = unknown>(): Promise<LooseDatabaseResult<T>>;
  then<TResult1 = LooseDatabaseResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: LooseDatabaseResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

function looseFrom(client: SupabaseClient<Database>, table: string): LooseQuery {
  return client.from(table as never) as unknown as LooseQuery;
}

function toConversationRecord(row: {
  id: string;
  institution_id: string | null;
  agent_id: string;
  public_state: string;
  version: number;
  expires_at: string;
  session_status?: string;
}): ConversationRecord {
  return {
    id: row.id,
    institutionId: row.institution_id,
    agentId: row.agent_id,
    publicState: row.public_state,
    version: row.version,
    expiresAt: row.expires_at,
    sessionStatus: row.session_status ?? row.public_state,
  };
}

function toPersistedTurn(row: {
  id: string;
  conversation_id: string;
  idempotency_key: string;
  request_hash: string;
  status: string;
  final_state: string | null;
  final_version: number | null;
  message_id: string | null;
  safe_error_code: string | null;
}): PersistedTurn {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    status: row.status,
    finalState: row.final_state,
    finalVersion: row.final_version,
    messageId: row.message_id,
    safeErrorCode: row.safe_error_code,
  };
}

type MessageAttachmentRow = {
  id: string;
  conversation_id: string;
  display_name: string;
  declared_mime: string;
  detected_mime: string | null;
  byte_size: number;
  state: string;
  expires_at: string;
};

type MessageAttachmentArtifactRow = {
  attachment_id: string;
  processing_state: string;
  encrypted_artifact_ref: string | null;
  artifact_iv: string | null;
  artifact_authentication_tag: string | null;
};

function safeDisplayName(value: unknown): string {
  return String(value ?? "lampiran")
    .normalize("NFKC")
    .replace(/[<>]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 260) || "lampiran";
}

function safeMime(row: MessageAttachmentRow): string {
  return (row.detected_mime || row.declared_mime || "application/octet-stream")
    .trim()
    .slice(0, 127) || "application/octet-stream";
}

function messageAttachmentSummary(
  row: MessageAttachmentRow,
  artifact: MessageAttachmentArtifactRow | undefined,
): ConversationView["messages"][number]["attachments"][number] | null {
  if (["expired", "deleted"].includes(row.state)) return null;

  const detectedMime = safeMime(row);
  let contextKind: "native_image" | "document" | "unavailable" = "unavailable";
  let contextState: "pending" | "ready" | "failed" | "unavailable" = "unavailable";

  if (NATIVE_IMAGE_MIMES.has(detectedMime)) {
    contextKind = "native_image";
    contextState = "ready";
  } else if (PARSEABLE_DOCUMENT_MIMES.has(detectedMime)) {
    contextKind = "document";
    if (!artifact || artifact.processing_state === "pending" || artifact.processing_state === "processing") {
      contextState = "pending";
    } else if (
      artifact.processing_state === "ready"
      && typeof artifact.encrypted_artifact_ref === "string"
      && typeof artifact.artifact_iv === "string"
      && typeof artifact.artifact_authentication_tag === "string"
    ) {
      contextState = "ready";
    } else {
      contextState = "failed";
    }
  }

  return {
    id: row.id,
    displayName: safeDisplayName(row.display_name),
    detectedMime,
    byteSize: Number.isSafeInteger(row.byte_size) && row.byte_size >= 0 ? row.byte_size : 0,
    contextKind,
    contextState,
  };
}

export class GovAgentRepositoryImpl implements GovAgentRepository {
  private client: SupabaseClient<Database>;

  constructor(client?: SupabaseClient<Database>) {
    this.client = client ?? adminClient();
  }

  async createConversation(input: {
    bindingHash: string;
    institutionId: string;
    agentId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: 0 }> {
    const { data, error } = await looseFrom(this.client, "agent_conversations")
      .insert({
        binding_hash: input.bindingHash,
        institution_id: input.institutionId,
        agent_id: input.agentId,
        public_state: "active",
        expires_at: input.expiresAt,
      })
      .select("id, version")
      .single<{ id: string; version: number }>();

    if (error) throw error;
    return { id: data.id, version: data.version as 0 };
  }

  async resumeOrCreateConversation(input: {
    bindingHash: string;
    institutionId: string;
    agentId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: number; sessionStatus: string; createdAt: string }> {
    const { data, error } = await this.client.rpc("resume_or_create_agent_conversation", {
      binding_hash: input.bindingHash,
      institution_id: null as unknown as string,
      agent_id: input.agentId,
      agent_version_id: null as unknown as string,
      expires_at: input.expiresAt,
    });

    if (error) throw error;
    const row = data?.[0];
    if (!row) throw new Error("RESUME_OR_CREATE_FAILED");

    return {
      id: row.id,
      version: row.version,
      sessionStatus: row.session_status,
      createdAt: row.created_at,
    };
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

  async requestCleanup(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<void> {
    const { error } = await this.client.rpc("request_agent_conversation_cleanup", {
      conversation_id: input.conversationId,
      binding_hash: input.bindingHash,
    });
    if (error) throw error;
  }

  async loadOwnedConversation(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<ConversationRecord | null> {
    const { data, error } = await this.client
      .from("agent_conversations")
      .select("*")
      .eq("id", input.conversationId)
      .eq("binding_hash", input.bindingHash)
      .maybeSingle();

    if (error || !data) return null;
    return toConversationRecord(data);
  }

  async loadOwnedConversationByBinding(bindingHash: string): Promise<ConversationRecord | null> {
    const { data, error } = await this.client
      .from("agent_conversations")
      .select("*")
      .eq("binding_hash", bindingHash)
      .eq("session_status", "active")
      .maybeSingle();

    if (error || !data) return null;
    return toConversationRecord(data);
  }

  async loadView(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<ConversationView | null> {
    const conversation = await this.loadOwnedConversation(input);
    if (!conversation) return null;

    const { data: messages } = await this.client
      .from("agent_messages")
      .select("*")
      .eq("conversation_id", input.conversationId)
      .order("ordinal", { ascending: true });

    const messageRows = messages ?? [];
    const referencedAttachmentIds = [
      ...new Set(
        messageRows.flatMap((message) =>
          Array.isArray(message.attachment_ids) ? message.attachment_ids : [],
        ),
      ),
    ];
    const attachmentSummaries = new Map<
      string,
      ConversationView["messages"][number]["attachments"][number]
    >();

    if (referencedAttachmentIds.length > 0) {
      const { data: attachmentRows, error: attachmentError } = await this.client
        .from("agent_attachments")
        .select(
          "id,conversation_id,display_name,declared_mime,detected_mime,byte_size,state,expires_at",
        )
        .eq("conversation_id", input.conversationId)
        .in("id", referencedAttachmentIds);

      if (!attachmentError && attachmentRows) {
        const { data: artifactRows, error: artifactError } = await this.client
          .from("agent_attachment_artifacts")
          .select(
            "attachment_id,processing_state,encrypted_artifact_ref,artifact_iv,artifact_authentication_tag",
          )
          .in("attachment_id", referencedAttachmentIds);
        const artifactById = new Map(
          (artifactError ? [] : artifactRows ?? []).map((artifact) => [
            artifact.attachment_id,
            artifact,
          ]),
        );

        for (const row of attachmentRows as MessageAttachmentRow[]) {
          const expiresAt = Date.parse(row.expires_at);
          if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) continue;
          const summary = messageAttachmentSummary(row, artifactById.get(row.id));
          if (summary) attachmentSummaries.set(row.id, summary);
        }
      }
    }

    const { data: snapshot } = await looseFrom(this.client, "agent_workflow_snapshots")
      .select("gate_state")
      .eq("conversation_id", input.conversationId)
      .maybeSingle<{ gate_state: unknown }>();

    let gateState: GateState | null = null;
    if (snapshot) {
      const parsed = gateStateSchema.safeParse(snapshot.gate_state);
      if (parsed.success) gateState = parsed.data;
    }

    return {
      conversationId: conversation.id,
      version: conversation.version,
      state: conversation.publicState as PublicWorkflowState,
      messages: messageRows.map((m) => ({
        id: m.id,
        role: m.role as "user" | "assistant",
        content: m.content,
        status: m.status as "committed" | "failed",
        citations: m.citations as ConversationView["messages"][0]["citations"],
        attachments: (Array.isArray(m.attachment_ids) ? m.attachment_ids : [])
          .map((id) => attachmentSummaries.get(id))
          .filter(
            (attachment): attachment is ConversationView["messages"][number]["attachments"][number] =>
              attachment !== undefined,
          ),
      })),
      prompt: gateState?.pendingPrompt ?? null,
    };
  }

  async beginTurn(input: {
    conversationId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<
    | { kind: "started"; turnId: string; conversation: ConversationRecord }
    | { kind: "existing"; turn: PersistedTurn }
    | { kind: "conflict"; actualVersion: number }
    | { kind: "idempotency_conflict" }
  > {
    const { data, error } = await this.client.rpc("begin_agent_turn", {
      conversation_id: input.conversationId,
      expected_version: input.expectedVersion,
      idempotency_key: input.idempotencyKey,
      request_hash: input.requestHash,
    });

    if (error) throw error;

    const result = data?.[0];
    if (!result) throw new Error("BEGIN_TURN_FAILED");

    if (result.kind === "started") {
      const { data: conversation, error: convError } = await this.client
        .from("agent_conversations")
        .select("*")
        .eq("id", input.conversationId)
        .single();

      if (convError || !conversation) throw new Error("CONVERSATION_NOT_FOUND");

      return {
        kind: "started",
        turnId: result.turn_id!,
        conversation: toConversationRecord(conversation),
      };
    }

    if (result.kind === "existing") {
      const { data: turnRow, error: turnError } = await this.client
        .from("agent_turns")
        .select("*")
        .eq("id", result.turn_id!)
        .single();

      if (turnError || !turnRow) throw new Error("TURN_NOT_FOUND");

      return {
        kind: "existing",
        turn: toPersistedTurn(turnRow),
      };
    }

    if (result.kind === "conflict") {
      return { kind: "conflict", actualVersion: result.actual_version };
    }

    return { kind: "idempotency_conflict" };
  }

  async loadSnapshot(conversationId: string): Promise<StoredSnapshot | null> {
    const { data, error } = await looseFrom(this.client, "agent_workflow_snapshots")
      .select("gate_state, run_state, skill_state, conversation_version")
      .eq("conversation_id", conversationId)
      .maybeSingle<{ gate_state: unknown; run_state: unknown; skill_state?: unknown; conversation_version: number }>();

    if (error || !data) return null;

    const parsed = gateStateSchema.safeParse(data.gate_state);
    if (!parsed.success) {
      throw new Error("SNAPSHOT_INVALID");
    }
    const skillState = skillActivationStateSchema.safeParse(data.skill_state ?? { schemaVersion: 1, activations: [] });
    if (!skillState.success) {
      throw new Error("SNAPSHOT_INVALID");
    }

    return {
      gateState: parsed.data,
      runState: typeof data.run_state === "string" ? data.run_state : null,
      skillState: skillState.data,
      conversationVersion: data.conversation_version as number,
    };
  }

  async commitBoundary(input: {
    conversationId: string;
    turnId: string;
    expectedVersion: number;
    state: PublicWorkflowState;
    gateState: GateState;
    runState: string | null;
    skillState?: SkillActivationState;
    messages: NewSafeMessage[];
    event: SafeAuditEvent;
  }): Promise<{ version: number; messageIds: string[] }> {
    const { conversationId, turnId, expectedVersion, state, gateState, runState, event } = input;

    // Verify turn exists and is running.
    const { data: turnRows, error: turnCheckError } = await looseFrom(this.client, "agent_turns")
      .select("id")
      .eq("id", turnId)
      .eq("conversation_id", conversationId)
      .eq("status", "running")
      .single<{ id: string }>();

    if (turnCheckError || !turnRows) {
      throw Object.assign(
        new Error(turnCheckError?.message ?? "TURN_NOT_FOUND_OR_NOT_RUNNING"),
        { code: "02000" },
      );
    }

    const attachmentIds = [
      ...new Set(input.messages.flatMap((message) => message.attachmentIds)),
    ];
    if (attachmentIds.length > 0) {
      const { data: ownedAttachments, error: attachmentError } = await this.client
        .from("agent_attachments")
        .select("id")
        .eq("conversation_id", conversationId)
        .in("id", attachmentIds);
      if (attachmentError || !ownedAttachments || ownedAttachments.length !== attachmentIds.length) {
        throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
          code: "ATTACHMENT_SCOPE_VIOLATION",
        });
      }
    }

    // New callers must use the transactionally atomic boundary RPC so
    // messages, workflow snapshots, activation state, and the conversation
    // version cannot diverge. The legacy branch remains solely for callers
    // compiled against the pre-activation interface during migration reads.
    if (input.skillState !== undefined) {
      const parsedGate = gateStateSchema.parse(gateState);
      const parsedSkillState = skillActivationStateSchema.parse(input.skillState);
      const { data, error } = await this.client.rpc("commit_agent_workflow_boundary", {
        p_conversation_id: conversationId,
        p_turn_id: turnId,
        p_expected_version: expectedVersion,
        p_state: state,
        p_gate_state: parsedGate as unknown as Json,
        p_run_state: runState,
        p_skill_state: parsedSkillState,
        p_messages: input.messages.map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          citations: message.citations,
          attachment_ids: message.attachmentIds,
        })),
        p_event_type: event.action,
        p_event_outcome: event.state,
        p_event_metadata: { state: event.state, timestamp: event.timestamp },
        p_correlation_id: event.correlationId || crypto.randomUUID(),
      });
      if (error) throw error;
      const result = data?.[0];
      if (!result) throw new Error("COMMIT_BOUNDARY_FAILED");
      return { version: result.new_version, messageIds: result.message_ids ?? [] };
    }

    // Atomically bump version. The remote may still have a pre-cutover
    // check constraint that rejects 'active' (the cutover replaces
    // 'routing'/'answering'/'collecting_fields' with 'active').
    const newVersion = expectedVersion + 1;
    const now = new Date().toISOString();
    let { data: updatedRows, error: updateError } = await looseFrom(this.client, "agent_conversations")
      .update({ version: newVersion, public_state: state, updated_at: now })
      .eq("id", conversationId)
      .eq("version", expectedVersion)
      .select("version")
      .single<{ version: number }>();

    if (updateError && updateError.code === "23514" && state === "active") {
      // Pre-cutover constraint — fall back to 'routing'.
      ({ data: updatedRows, error: updateError } = await looseFrom(this.client, "agent_conversations")
        .update({ version: newVersion, public_state: "routing", updated_at: now })
        .eq("id", conversationId)
        .eq("version", expectedVersion)
        .select("version")
        .single<{ version: number }>());
    }

    if (updateError || !updatedRows) {
      throw Object.assign(
        new Error(updateError?.message ?? "VERSION_CONFLICT"),
        { code: "23514" },
      );
    }

    // Insert messages.
    const messageIds: string[] = [];
    if (input.messages.length > 0) {
      const { data: lastMsg, error: lastMsgError } = await looseFrom(this.client, "agent_messages")
        .select("ordinal")
        .eq("conversation_id", conversationId)
        .order("ordinal", { ascending: false })
        .limit(1)
        .single<{ ordinal: number | null }>();

      let ordinal = 0;
      if (!lastMsgError && lastMsg) ordinal = (lastMsg.ordinal ?? 0) + 1;

      for (const message of input.messages) {
        const { data: inserted, error: insertError } = await looseFrom(this.client, "agent_messages")
          .insert({
            id: message.id,
            conversation_id: conversationId,
            ordinal,
            role: message.role,
            content: message.content,
            status: "committed",
            citations: message.citations,
            attachment_ids: message.attachmentIds,
          })
          .select("id")
          .single<{ id: string }>();

        if (insertError) throw insertError;
        messageIds.push(inserted.id);
        ordinal++;
      }
    }

    // Upsert workflow snapshot — try new column names first, fall back to old.
    const parsedGate = gateStateSchema.parse(gateState);
    const { error: snapshotError } = await looseFrom(this.client, "agent_workflow_snapshots")
      .upsert({
        conversation_id: conversationId,
        gate_state: parsedGate,
        run_state: runState,
        schema_version: 1,
        conversation_version: newVersion,
        updated_at: now,
      }, { onConflict: "conversation_id" });

    if (snapshotError) {
      if (snapshotError.code === "PGRST202" || snapshotError.code === "PGRST204" || snapshotError.code === "42703") {
        const { error: oldSnapshotError } = await looseFrom(this.client, "agent_workflow_snapshots")
          .upsert({
            conversation_id: conversationId,
            workflow_snapshot: parsedGate,
            workflow_engine_snapshot: typeof runState === "string"
              ? { serialized: runState }
              : {},
            schema_version: 1,
            conversation_version: newVersion,
            updated_at: now,
          }, { onConflict: "conversation_id" });
        if (oldSnapshotError) throw oldSnapshotError;
      } else {
        throw snapshotError;
      }
    }

    // Insert audit event (best-effort; pre-cutover constraints may reject).
    try {
      const { error: eventInsertError } = await looseFrom(this.client, "agent_events")
        .insert({
          conversation_id: conversationId,
          correlation_id: input.event.correlationId || crypto.randomUUID(),
          event_type: event.action,
          public_state: event.state,
          outcome: event.state,
          metadata: { state: event.state, timestamp: event.timestamp },
          expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        });
      if (eventInsertError) {
        // pre-cutover constraint may reject event_type values
      }
    } catch {
      // best effort
    }

    return { version: newVersion, messageIds };
  }

  async listCommittedMessages(input: {
    conversationId: string;
    limit: number;
  }): Promise<Array<{ id: string; role: "user" | "assistant"; content: string }>> {
    const { data, error } = await looseFrom(this.client, "agent_messages")
      .select("id, role, content")
      .eq("conversation_id", input.conversationId)
      .eq("status", "committed")
      .order("ordinal", { ascending: false })
      .limit(input.limit);

    if (error || !data) return [];
    return (data as Array<{ id: string; role: string; content: string }>)
      .reverse()
      .map((m) => ({
        id: m.id,
        role: m.role as "user" | "assistant",
        content: m.content,
      }));
  }

  async finishTurn(input: {
    turnId: string;
    status: "completed" | "failed" | "unknown";
    finalState: PublicWorkflowState;
    finalVersion: number;
    messageId: string | null;
    safeErrorCode: string | null;
  }): Promise<void> {
    const { error } = await this.client
      .from("agent_turns")
      .update({
        status: input.status,
        final_state: input.finalState,
        final_version: input.finalVersion,
        message_id: input.messageId,
        safe_error_code: input.safeErrorCode,
      })
      .eq("id", input.turnId);

    if (error) throw error;
  }

  async deleteConversation(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<boolean> {
    const { error } = await this.client.rpc("delete_agent_conversation", {
      target_conversation_id: input.conversationId,
      target_binding_hash: input.bindingHash,
    });

    return !error;
  }
}
