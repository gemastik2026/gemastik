import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database, Json } from "@/lib/supabase/database.types";
import {
  workflowSnapshotSchema,
  type ConversationView,
  type PublicWorkflowState,
  type WorkflowSnapshot,
} from "./contracts";
import {
  assertSafePayload,
  assertSafeWorkflowEngineSnapshot,
  safeEventMetadata,
} from "./privacy";

export interface ConversationRecord {
  id: string;
  institutionId: string;
  agentId: string;
  agentVersionId: string;
  publicState: string;
  version: number;
  expiresAt: string;
}

export interface PersistedTurn {
  id: string;
  conversationId: string;
  idempotencyKey: string;
  status: string;
  finalState: string | null;
  finalVersion: number | null;
  messageId: string | null;
  safeErrorCode: string | null;
}

export interface StoredSnapshot {
  workflowSnapshot: Record<string, unknown>;
  workflowEngineSnapshot: Record<string, unknown>;
  schemaVersion: number;
  conversationVersion: number;
}

export interface NewSafeMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }>;
}

export interface SafeAuditEvent {
  correlationId: string;
  eventType: string;
  outcome: string;
  metadata: Record<string, unknown>;
}

export interface GovAgentRepository {
  createConversation(input: {
    bindingHash: string;
    institutionId: string;
    agentId: string;
    agentVersionId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: 0 }>;

  loadOwnedConversation(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<ConversationRecord | null>;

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
    workflowSnapshot: WorkflowSnapshot;
    workflowEngineSnapshot: Record<string, unknown>;
    messages: NewSafeMessage[];
    event: SafeAuditEvent;
  }): Promise<{ version: number; messageIds: string[] }>;

  finishTurn(input: {
    turnId: string;
    status: "completed" | "failed" | "unknown";
    finalState: PublicWorkflowState;
    finalVersion: number;
    messageId: string | null;
    safeErrorCode: string | null;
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

function toConversationRecord(row: {
  id: string;
  institution_id: string;
  agent_id: string;
  agent_version_id: string;
  public_state: string;
  version: number;
  expires_at: string;
}): ConversationRecord {
  return {
    id: row.id,
    institutionId: row.institution_id,
    agentId: row.agent_id,
    agentVersionId: row.agent_version_id,
    publicState: row.public_state,
    version: row.version,
    expiresAt: row.expires_at,
  };
}

function toPersistedTurn(row: {
  id: string;
  conversation_id: string;
  idempotency_key: string;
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
    status: row.status,
    finalState: row.final_state,
    finalVersion: row.final_version,
    messageId: row.message_id,
    safeErrorCode: row.safe_error_code,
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
    agentVersionId: string;
    expiresAt: string;
  }): Promise<{ id: string; version: 0 }> {
    const { data, error } = await this.client
      .from("agent_conversations")
      .insert({
        binding_hash: input.bindingHash,
        institution_id: input.institutionId,
        agent_id: input.agentId,
        agent_version_id: input.agentVersionId,
        public_state: "routing",
        expires_at: input.expiresAt,
      })
      .select("id, version")
      .single();

    if (error) throw error;
    return { id: data.id, version: data.version as 0 };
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

    const { data: snapshot } = await this.client
      .from("agent_workflow_snapshots")
      .select("workflow_snapshot")
      .eq("conversation_id", input.conversationId)
      .maybeSingle();

    let workflowSnapshot: WorkflowSnapshot | null = null;
    if (snapshot) {
      const parsed = workflowSnapshotSchema.safeParse(snapshot.workflow_snapshot);
      if (parsed.success) workflowSnapshot = parsed.data;
    }

    return {
      conversationId: conversation.id,
      version: conversation.version,
      state: conversation.publicState as PublicWorkflowState,
      messages: (messages ?? []).map((m) => ({
        id: m.id,
        role: m.role as "user" | "assistant",
        content: m.content,
        status: m.status as "committed" | "failed",
        citations: m.citations as ConversationView["messages"][0]["citations"],
      })),
      prompt: workflowSnapshot?.pendingPrompt ?? null,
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
    const { data: existingTurn } = await this.client
      .from("agent_turns")
      .select("*")
      .eq("conversation_id", input.conversationId)
      .eq("idempotency_key", input.idempotencyKey)
      .maybeSingle();

    if (existingTurn) {
      return {
        kind: "existing",
        turn: toPersistedTurn(existingTurn),
      };
    }

    const { data: conversation, error: lockError } = await this.client
      .from("agent_conversations")
      .select("*")
      .eq("id", input.conversationId)
      .single();

    if (lockError || !conversation) {
      throw new Error("CONVERSATION_NOT_FOUND");
    }

    if (conversation.version !== input.expectedVersion) {
      return { kind: "conflict", actualVersion: conversation.version };
    }

    const { data: hashConflict } = await this.client
      .from("agent_turns")
      .select("id")
      .eq("conversation_id", input.conversationId)
      .eq("request_hash", input.requestHash)
      .maybeSingle();

    if (hashConflict) {
      return { kind: "idempotency_conflict" };
    }

    const { data: newTurn, error: insertError } = await this.client
      .from("agent_turns")
      .insert({
        conversation_id: input.conversationId,
        idempotency_key: input.idempotencyKey,
        request_hash: input.requestHash,
        expected_version: input.expectedVersion,
        status: "running",
      })
      .select("id")
      .single();

    if (insertError || !newTurn) throw insertError ?? new Error("TURN_INSERT_FAILED");

    return {
      kind: "started",
      turnId: newTurn.id,
      conversation: toConversationRecord(conversation),
    };
  }

  async loadSnapshot(conversationId: string): Promise<StoredSnapshot | null> {
    const { data, error } = await this.client
      .from("agent_workflow_snapshots")
      .select("*")
      .eq("conversation_id", conversationId)
      .maybeSingle();

    if (error || !data) return null;

    return {
      workflowSnapshot: data.workflow_snapshot as Record<string, unknown>,
      workflowEngineSnapshot: data.workflow_engine_snapshot as Record<string, unknown>,
      schemaVersion: data.schema_version,
      conversationVersion: data.conversation_version,
    };
  }

  async commitBoundary(input: {
    conversationId: string;
    turnId: string;
    expectedVersion: number;
    state: PublicWorkflowState;
    workflowSnapshot: WorkflowSnapshot;
    workflowEngineSnapshot: Record<string, unknown>;
    messages: NewSafeMessage[];
    event: SafeAuditEvent;
  }): Promise<{ version: number; messageIds: string[] }> {
    const parsed = workflowSnapshotSchema.parse(input.workflowSnapshot);
    assertSafePayload(parsed);
    assertSafeWorkflowEngineSnapshot(input.workflowEngineSnapshot);

    for (const msg of input.messages) {
      assertSafePayload({ content: msg.content });
    }

    const sanitizedMetadata = safeEventMetadata(input.event.metadata);

    const { data, error } = await this.client.rpc("commit_agent_workflow_boundary", {
      p_conversation_id: input.conversationId,
      p_turn_id: input.turnId,
      p_expected_version: input.expectedVersion,
      p_state: input.state,
      p_workflow_snapshot: parsed as unknown as Json,
      p_workflow_engine_snapshot: input.workflowEngineSnapshot as unknown as Json,
      p_messages: input.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        citations: m.citations as unknown as Json,
      })) as unknown as Json,
      p_event_type: input.event.eventType,
      p_event_outcome: input.event.outcome,
      p_event_metadata: sanitizedMetadata as unknown as Json,
      p_correlation_id: input.event.correlationId,
    });

    if (error) throw error;

    const result = data?.[0];
    if (!result) throw new Error("COMMIT_BOUNDARY_FAILED");

    return { version: result.new_version, messageIds: result.message_ids };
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
