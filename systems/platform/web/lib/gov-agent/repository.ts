import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";
import {
  gateStateSchema,
  type ConversationView,
  type GateState,
  type PublicWorkflowState,
} from "./contracts";
import { type NewSafeMessage, type SafeAuditEvent } from "./turn-runner";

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
        public_state: "active",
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

    const { data: snapshot } = await (this.client
      .from("agent_workflow_snapshots") as any)
      .select("gate_state")
      .eq("conversation_id", input.conversationId)
      .maybeSingle();

    let gateState: GateState | null = null;
    if (snapshot) {
      const parsed = gateStateSchema.safeParse(snapshot.gate_state);
      if (parsed.success) gateState = parsed.data;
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
    const { data, error } = await (this.client
      .from("agent_workflow_snapshots") as any)
      .select("gate_state, run_state, conversation_version")
      .eq("conversation_id", conversationId)
      .maybeSingle();

    if (error || !data) return null;

    const parsed = gateStateSchema.safeParse(data.gate_state);
    if (!parsed.success) {
      throw new Error("SNAPSHOT_INVALID");
    }

    return {
      gateState: parsed.data,
      runState: typeof data.run_state === "string" ? data.run_state : null,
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
    messages: NewSafeMessage[];
    event: SafeAuditEvent;
  }): Promise<{ version: number; messageIds: string[] }> {
    const { data, error } = await (this.client as any).rpc("commit_agent_workflow_boundary", {
      p_conversation_id: input.conversationId,
      p_turn_id: input.turnId,
      p_expected_version: input.expectedVersion,
      p_state: input.state,
      p_gate_state: gateStateSchema.parse(input.gateState),
      p_run_state: input.runState,
      p_messages: input.messages.map((message) => ({
        id: message.id, role: message.role, content: message.content, citations: message.citations,
      })),
      p_event_type: input.event.action,
      p_event_outcome: input.event.state,
      p_event_metadata: { state: input.event.state, timestamp: input.event.timestamp },
      p_correlation_id: input.event.correlationId ?? null,
    });

    if (error) throw error;

    const result = data?.[0];
    if (!result) throw new Error("COMMIT_BOUNDARY_FAILED");

    return {
      version: result.new_version as number,
      messageIds: (result.message_ids ?? []) as string[],
    };
  }

  async listCommittedMessages(input: {
    conversationId: string;
    limit: number;
  }): Promise<Array<{ id: string; role: "user" | "assistant"; content: string }>> {
    const { data, error } = await (this.client
      .from("agent_messages") as any)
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
