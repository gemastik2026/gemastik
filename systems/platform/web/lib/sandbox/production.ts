import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { agentDraftSchema } from "@/lib/agents/schema";
import { getAgentEditorData } from "@/lib/agents/service";
import type { AgentDraft } from "@/lib/agents/types";
import { createLlamaIndexModels } from "@/lib/llamaindex/model";
import { retrievePublishedKnowledge } from "@/lib/llamaindex/retrieval";
import { callMappedTool, testTool } from "@/lib/mcp/service";
import { fromPostgresBytea, toPostgresBytea } from "@/lib/mcp/crypto";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import type { SandboxPorts } from "./orchestrator";
import type {
  LoadedSandboxTarget,
  SandboxRunResult,
  SandboxSafeError,
  SandboxToolConfiguration,
  StoredSandboxRun,
} from "./types";
import { openPendingMutation, sealPendingMutation } from "./persistence";

const uuid = z.uuid();
const publicStatuses = new Set(["completed", "failed", "unknown", "confirmation_required"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function json(value: unknown) {
  return sanitizeTrace(value) as Json;
}

function pendingContext(runId: string, institutionId: string, toolId: string) {
  return `${runId}:${institutionId}:${toolId}`;
}

async function assertSandboxAdmin(actorId: string, institutionId: string) {
  uuid.parse(actorId); uuid.parse(institutionId);
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("institution_members")
    .select("user_id,status,role,institutions!inner(status),profiles!inner(disabled_at)")
    .eq("user_id", actorId)
    .eq("institution_id", institutionId)
    .eq("status", "active")
    .eq("role", "institution_admin")
    .maybeSingle();
  if (error || !data || data.institutions.status !== "active" || data.profiles.disabled_at !== null) {
    throw new Error("SANDBOX_ACTOR_SCOPE_MISMATCH");
  }
  return supabase;
}

function parseVersionSnapshot(snapshot: unknown, institutionId: string, agentId: string) {
  const candidate = record(snapshot);
  if (candidate.schemaVersion !== 1 || candidate.model !== "qwen3:14b" || candidate.embeddingModel !== "nomic-embed-text") {
    throw new Error("AGENT_VERSION_SNAPSHOT_INVALID");
  }
  const parsed = agentDraftSchema.parse({ ...candidate, institutionId, lockVersion: 1 });
  if (parsed.id !== agentId) throw new Error("AGENT_VERSION_SCOPE_MISMATCH");
  return parsed;
}

async function toolConfigurations(institutionId: string, draft: AgentDraft): Promise<SandboxToolConfiguration[]> {
  const mappings = draft.skills.flatMap((skill) => skill.tools.map((mapping) => ({ skillId: skill.id, ...mapping })));
  const toolIds = [...new Set(mappings.map((mapping) => mapping.toolId))];
  if (!toolIds.length) return [];
  const { data, error } = await createAdminSupabase()
    .from("mcp_tools")
    .select("id,name,description,input_schema,is_active,institution_id")
    .eq("institution_id", institutionId)
    .in("id", toolIds);
  if (error) throw new Error("SANDBOX_TOOL_CONFIGURATION_FAILED");
  const tools = new Map(data.map((tool) => [tool.id, tool]));
  return mappings.flatMap((mapping) => {
    const tool = tools.get(mapping.toolId);
    if (!tool || tool.institution_id !== institutionId) return [];
    return [{
      id: tool.id,
      skillId: mapping.skillId,
      name: tool.name,
      description: tool.description,
      inputSchema: record(tool.input_schema),
      active: tool.is_active,
      mutation: mapping.mutation,
      requiresConfirmation: mapping.requiresConfirmation,
    }];
  });
}

  async function loadTarget(input: Parameters<SandboxPorts["loadTarget"]>[0]): Promise<LoadedSandboxTarget> {
  const supabase = await assertSandboxAdmin(input.actorId, input.institutionId);
  const { data: agent, error: agentError } = await supabase
    .from("agents")
    .select("id,institution_id,name,description,instructions,fallback_message,active_version_id")
    .eq("id", input.agentId)
    .eq("institution_id", input.institutionId)
    .maybeSingle();
  if (agentError || !agent) throw new Error("AGENT_SCOPE_MISMATCH");

  let draft: AgentDraft;
  let versionId: string | null = null;
  if (input.target === "draft") {
    const editor = await getAgentEditorData(input.institutionId, input.agentId);
    if (!editor.draft) throw new Error("AGENT_SCOPE_MISMATCH");
    draft = editor.draft;
  } else {
    versionId = input.versionId ?? agent.active_version_id;
    if (!versionId || versionId !== agent.active_version_id) throw new Error("AGENT_VERSION_SCOPE_MISMATCH");
    const { data: version, error: versionError } = await supabase
      .from("agent_versions")
      .select("id,agent_id,institution_id,snapshot")
      .eq("id", versionId)
      .eq("agent_id", input.agentId)
      .eq("institution_id", input.institutionId)
      .maybeSingle();
    if (versionError || !version) throw new Error("AGENT_VERSION_SCOPE_MISMATCH");
    draft = parseVersionSnapshot(version.snapshot, input.institutionId, input.agentId);
  }

  let ingestionBatchIds: string[] = [];
  let revisionIds: string[] = [];
  if (versionId) {
    const { data: batches } = await supabase
      .from("knowledge_ingestion_batches")
      .select("id, revision_id")
      .eq("institution_id", input.institutionId)
      .eq("agent_version_id", versionId)
      .eq("status", "active");
    if (batches) {
      ingestionBatchIds = batches.map((b) => b.id);
      revisionIds = [...new Set(batches.map((b) => b.revision_id))];
    }
  }

  const scenario = input.scenarioId ? draft.scenarios.find((candidate) => candidate.id === input.scenarioId) : undefined;
  if (input.scenarioId && !scenario) throw new Error("SCENARIO_SCOPE_MISMATCH");
  return {
    institutionId: input.institutionId,
    agentId: input.agentId,
    target: input.target,
    versionId,
    agent: {
      id: draft.id,
      institutionId: draft.institutionId,
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
      fallbackMessage: draft.fallbackMessage,
      knowledgeSourceIds: draft.agentKnowledge.map((scope) => scope.sourceId),
      skills: draft.skills.map(({ id, name, description, instructions, active, knowledge }) => ({
        id, name, description, instructions, active,
        knowledgeSourceIds: knowledge.map((scope) => scope.sourceId),
      })),
    },
    tools: await toolConfigurations(input.institutionId, draft),
    scenario: scenario ? { id: scenario.id, assertions: scenario.assertions } : null,
    ingestionBatchIds,
    revisionIds,
  };
}

function databaseStatus(status: SandboxRunResult["status"]) {
  return status === "completed" ? "passed" as const : status;
}

function publicStatus(status: "passed" | "failed" | "unknown" | "confirmation_required") {
  return status === "passed" ? "completed" as const : status;
}

function storedAssertions(run: StoredSandboxRun) {
  return json({
    evaluation: run.assertions,
    selectedSkillId: run.selectedSkillId,
    selectedScenarioId: run.scenarioId,
  });
}

function insertPayload(run: StoredSandboxRun) {
  const pending = run.pendingMutation;
  const sealed = pending ? sealPendingMutation({
    input: pending.input,
    answerIntent: pending.answerIntent,
  }, undefined, pendingContext(run.runId, run.institutionId, pending.tool.id)) : null;
  return {
    id: run.runId,
    institution_id: run.institutionId,
    agent_id: run.agentId,
    scenario_id: run.target === "draft" ? run.scenarioId : null,
    target: run.target,
    version_id: run.versionId,
    input: run.input,
    response: run.response,
    status: databaseStatus(run.status),
    assertions: storedAssertions(run),
    citations: json(run.citations),
    retrieval_trace: json(run.retrievalTrace),
    tool_trace: json(run.toolTrace),
    latency_ms: run.latencyMs,
    error: run.error ? json(run.error) : null,
    pending_mutation: pending ? json({
      skillId: pending.skillId,
      toolId: pending.tool.id,
      toolName: pending.tool.name,
      procedural: pending.procedural,
    }) : null,
    pending_input_ciphertext: sealed ? toPostgresBytea(sealed.ciphertext) : null,
    pending_input_iv: sealed ? toPostgresBytea(sealed.iv) : null,
    pending_input_tag: sealed ? toPostgresBytea(sealed.tag) : null,
    created_by: run.actorId,
  };
}

function rowToStored(row: {
  id: string; institution_id: string; agent_id: string; scenario_id: string | null;
  target: "draft" | "active_version"; version_id: string | null; input: string; response: string | null;
  status: "passed" | "failed" | "unknown" | "confirmation_required"; assertions: Json;
  citations: Json; retrieval_trace: Json; tool_trace: Json; latency_ms: number | null; error: Json | null; created_by: string;
  pending_mutation: Json | null; pending_input_ciphertext: string | null; pending_input_iv: string | null; pending_input_tag: string | null;
}): StoredSandboxRun {
  const assertionRecord = record(row.assertions);
  const evaluation = record(assertionRecord.evaluation);
  const rawToolTrace = Array.isArray(row.tool_trace) ? row.tool_trace.map(record) : [];
  const rawError = record(row.error);
  const pendingMetadata = record(row.pending_mutation);
  const status = publicStatus(row.status);
  if (!publicStatuses.has(status)) throw new Error("SANDBOX_RUN_INVALID");
  return {
    runId: row.id,
    actorId: row.created_by,
    institutionId: row.institution_id,
    agentId: row.agent_id,
    scenarioId: typeof assertionRecord.selectedScenarioId === "string" ? assertionRecord.selectedScenarioId : row.scenario_id,
    target: row.target,
    versionId: row.version_id,
    input: row.input,
    response: row.response ?? "",
    status,
    citations: (Array.isArray(row.citations) ? row.citations : []) as StoredSandboxRun["citations"],
    retrievalTrace: (Array.isArray(row.retrieval_trace) ? row.retrieval_trace : []) as StoredSandboxRun["retrievalTrace"],
    toolTrace: rawToolTrace as StoredSandboxRun["toolTrace"],
    latencyMs: row.latency_ms ?? 0,
    assertions: typeof evaluation.passed === "boolean" && Array.isArray(evaluation.checks) ? evaluation as StoredSandboxRun["assertions"] : null,
    selectedSkillId: typeof assertionRecord.selectedSkillId === "string" ? assertionRecord.selectedSkillId : null,
    error: status === "failed" || status === "unknown" ? {
      code: typeof rawError.code === "string" ? rawError.code : "SANDBOX_FAILED",
      message: typeof rawError.message === "string" ? rawError.message : "Sandbox tidak dapat menyelesaikan permintaan.",
      subsystem: (["ollama", "retrieval", "mcp", "validation", "persistence"].includes(String(rawError.subsystem)) ? rawError.subsystem : "persistence") as SandboxSafeError["subsystem"],
    } : null,
    pendingMutation: status === "confirmation_required" &&
      typeof pendingMetadata.toolId === "string" &&
      typeof pendingMetadata.skillId === "string" &&
      typeof pendingMetadata.toolName === "string" &&
      typeof pendingMetadata.procedural === "boolean" &&
      row.pending_input_ciphertext && row.pending_input_iv && row.pending_input_tag
      ? (() => {
        const canonical = openPendingMutation({
          ciphertext: fromPostgresBytea(row.pending_input_ciphertext!),
          iv: fromPostgresBytea(row.pending_input_iv!),
          tag: fromPostgresBytea(row.pending_input_tag!),
        }, undefined, pendingContext(row.id, row.institution_id, pendingMetadata.toolId as string));
        return {
          skillId: pendingMetadata.skillId as string,
          tool: { id: pendingMetadata.toolId as string, name: pendingMetadata.toolName as string },
          input: record(canonical.input),
          answerIntent: typeof canonical.answerIntent === "string" ? canonical.answerIntent : "Selesaikan permintaan.",
          procedural: pendingMetadata.procedural as boolean,
        };
      })()
      : null,
  } as StoredSandboxRun;
}

async function loadRun(input: Parameters<SandboxPorts["loadRun"]>[0]) {
  const supabase = await assertSandboxAdmin(input.actorId, input.institutionId);
  const { data, error } = await supabase.from("sandbox_runs").select("*")
    .eq("id", input.runId).eq("institution_id", input.institutionId).maybeSingle();
  if (error) throw new Error("SANDBOX_RUN_LOAD_FAILED");
  return data ? rowToStored(data) : null;
}

export const productionSandboxPorts: SandboxPorts = {
  newRunId: randomUUID,
  loadTarget,
  async generate(request) {
    const response = await createLlamaIndexModels().llm.complete({
      prompt: `${request.system}\n\n${request.prompt}`,
    });
    return response.text;
  },
  retrieve: async (input) => {
    const result = await retrievePublishedKnowledge({
      query: input.query,
      institutionId: input.institutionId,
      agentId: input.agentId,
      agentVersionId: input.agentVersionId ?? "",
      skillId: input.skillId,
      sourceIds: input.sourceIds ?? [],
      revisionIds: input.revisionIds ?? [],
      ingestionBatchIds: input.ingestionBatchIds ?? [],
    });
    const chunks = result.nodes.map((node) => ({
      chunkId: node.id,
      sourceId: node.sourceId,
      sourceTitle: node.sourceTitle,
      content: node.content,
      location: {},
      similarity: node.score,
    }));
    return { chunks, citations: result.citations };
  },
  async callTool(input) {
    if (input.target === "draft") {
      return testTool({
        actorId: input.actorId, institutionId: input.institutionId, skillId: input.skillId,
        toolId: input.toolId, input: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey,
      });
    }
    return callMappedTool({
      institutionId: input.institutionId, agentId: input.agentId, skillId: input.skillId,
      toolName: input.toolName, input: input.input, confirmed: input.confirmed, idempotencyKey: input.idempotencyKey,
    });
  },
  async saveRun(run) {
    const { error } = await createAdminSupabase().from("sandbox_runs").insert(insertPayload(run));
    if (error) throw new Error("SANDBOX_RUN_SAVE_FAILED");
  },
  loadRun,
  async claimMutation(input) {
    const supabase = await assertSandboxAdmin(input.actorId, input.institutionId);
    const error: SandboxSafeError = {
      code: "MCP_RESULT_UNKNOWN",
      message: "Hasil mutasi tidak diketahui. Verifikasi sistem eksternal sebelum tindakan berikutnya.",
      subsystem: "mcp",
    };
    const { data, error: claimError } = await supabase.from("sandbox_runs")
      .update({
        status: "unknown",
        error: json(error),
        pending_mutation: null,
        pending_input_ciphertext: null,
        pending_input_iv: null,
        pending_input_tag: null,
      })
      .eq("id", input.runId)
      .eq("institution_id", input.institutionId)
      .eq("status", "confirmation_required")
      .select("*")
      .maybeSingle();
    if (claimError) throw new Error("SANDBOX_CONFIRMATION_CLAIM_FAILED");
    return data ? rowToStored(data) : null;
  },
  async finishRun(run) {
    const { data, error } = await createAdminSupabase().from("sandbox_runs")
      .update({
        response: run.response,
        status: databaseStatus(run.status),
        assertions: storedAssertions(run),
        citations: json(run.citations),
        retrieval_trace: json(run.retrievalTrace),
        tool_trace: json(run.toolTrace),
        latency_ms: run.latencyMs,
        error: run.error ? json(run.error) : null,
        pending_mutation: null,
        pending_input_ciphertext: null,
        pending_input_iv: null,
        pending_input_tag: null,
      })
      .eq("id", run.runId)
      .eq("institution_id", run.institutionId)
      .eq("status", "unknown")
      .select("id")
      .maybeSingle();
    if (error || !data) throw new Error("SANDBOX_FINALIZE_FAILED");
  },
  async updateScenario(input) {
    const { error } = await createAdminSupabase().from("agent_test_scenarios")
      .update({ last_run_id: input.runId })
      .eq("id", input.scenarioId)
      .eq("institution_id", input.institutionId);
    if (error) throw new Error("SANDBOX_SCENARIO_UPDATE_FAILED");
  },
  async appendAudit(input) {
    const result = input.status === "unknown" ? "unknown" : input.status === "failed" ? "failure" : "success";
    const { error } = await createAdminSupabase().from("audit_events").insert({
      institution_id: input.institutionId,
      actor_id: input.actorId,
      action: "sandbox.run",
      object_type: "sandbox_run",
      object_id: input.runId,
      result,
      metadata: { target: input.target, status: input.status, latencyMs: input.latencyMs },
    });
    if (error) throw new Error("SANDBOX_AUDIT_FAILED");
  },
};
