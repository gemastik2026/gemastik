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

// The workflow uses descriptive action names, while the persisted audit table
// deliberately accepts a small, stable taxonomy. Keep that translation at the
// repository boundary so a valid conversation can never fail to commit merely
// because a new workflow action is introduced.
function persistedEventType(action: string): string {
  if (action.startsWith("information_")) return action === "information_no_evidence" ? "fallback" : "retrieval";
  if (action.startsWith("mcp_") || action.includes("tool") || action.startsWith("status_lookup")) return "tool_execution";
  if (action.startsWith("consent")) return "consent";
  if (action.startsWith("confirmation")) return "confirmation";
  if (action.includes("handoff")) return "handoff";
  if (action.includes("error") || action.startsWith("invalid")) return "error";
  if (action.includes("unknown") || action.startsWith("unhandled")) return "unknown";
  return "routing";
}

function persistedEventOutcome(outcome: string): string {
  if (outcome === "completed") return "success";
  if (outcome === "handoff") return "handoff";
  if (outcome === "failed") return "failure";
  return "unknown";
}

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
    const { data, error } = await (this.client
      .from("agent_conversations") as any)
      .insert({
        binding_hash: input.bindingHash,
        institution_id: input.institutionId,
        agent_id: input.agentId,
        public_state: "routing",
        expires_at: input.expiresAt,
      })
      .select("id, version")
      .single();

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
      institution_id: input.institutionId,
      agent_id: input.agentId,
      agent_version_id: null as any,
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

    // The deployed legacy RPC casts message roles using an unqualified enum
    // while running with an empty search_path. Commit state, audit data, and
    // the optimistic version through that RPC, then insert the safe messages
    // through PostgREST where enum values are resolved correctly.
    const { data, error } = await this.client.rpc("commit_agent_workflow_boundary", {
      p_conversation_id: input.conversationId,
      p_turn_id: input.turnId,
      p_expected_version: input.expectedVersion,
      p_state: input.state,
      p_workflow_snapshot: parsed as unknown as Json,
      p_workflow_engine_snapshot: input.workflowEngineSnapshot as unknown as Json,
      p_messages: [] as unknown as Json,
      p_event_type: persistedEventType(input.event.eventType),
      p_event_outcome: persistedEventOutcome(input.event.outcome),
      p_event_metadata: sanitizedMetadata as unknown as Json,
      p_correlation_id: input.event.correlationId,
    });

    if (error) throw error;

    const result = data?.[0];
    if (!result) throw new Error("COMMIT_BOUNDARY_FAILED");

    if (input.messages.length > 0) {
      const { data: existingMessages, error: existingMessagesError } = await this.client
        .from("agent_messages")
        .select("ordinal")
        .eq("conversation_id", input.conversationId)
        .order("ordinal", { ascending: false })
        .limit(1);
      if (existingMessagesError) throw existingMessagesError;

      const nextOrdinal = (existingMessages?.[0]?.ordinal ?? -1) + 1;
      const { error: messagesError } = await this.client
        .from("agent_messages")
        .insert(input.messages.map((message, index) => ({
          id: message.id,
          conversation_id: input.conversationId,
          ordinal: nextOrdinal + index,
          role: message.role,
          content: message.content,
          status: "committed" as const,
          citations: message.citations as unknown as Json,
        })));
      if (messagesError) throw messagesError;
    }

    return {
      version: result.new_version,
      messageIds: input.messages.map((message) => message.id),
    };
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
