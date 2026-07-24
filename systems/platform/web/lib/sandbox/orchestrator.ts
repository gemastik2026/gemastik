import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  GENERATION_MODEL,
  type GenerateRequest,
  type GenerationModel,
} from "@/lib/ai/types";
type RetrievedChunk = {
  chunkId: string;
  sourceId: string;
  sourceTitle: string;
  content: string;
  location: Record<string, unknown>;
  similarity: number;
};
import type { McpCallResult } from "@/lib/mcp/types";
import { authorizeToolCall, validateToolArguments } from "@/lib/mcp/policy";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import { evaluateAssertions } from "./assertions";
import { answerFormat, buildAnswerPrompt, buildClassificationPrompt, classificationFormat } from "./prompt";
import { pendingMutationKeyFromEnv } from "./persistence";
import {
  modelDecisionSchema,
  sandboxTargetSchema,
  type ConfirmSandboxMutationInput,
  type LoadedSandboxTarget,
  type RunSandboxInput,
  type SandboxRunResult,
  type SandboxSafeError,
  type SandboxToolTrace,
  type StoredSandboxRun,
} from "./types";

const uuid = z.uuid();
const runInputSchema = z.object({
  actorId: uuid,
  institutionId: uuid,
  agentId: uuid,
  target: sandboxTargetSchema,
  versionId: uuid.optional(),
  scenarioId: uuid.optional(),
  input: z.string().trim().min(1).max(8_000),
});
const confirmationInputSchema = z.object({
  actorId: uuid,
  institutionId: uuid,
  runId: uuid,
  idempotencyKey: uuid,
});
const answerSchema = z.object({
  response: z.string().trim().min(1).max(16_000),
  citedSourceIds: z.array(z.uuid()).max(6),
});
const VALIDATION_IDEMPOTENCY_KEY = "00000000-0000-4000-8000-000000000001";

export type SandboxPorts = {
  newRunId?: () => string;
  now?: () => number;
  loadTarget(input: RunSandboxInput): Promise<LoadedSandboxTarget>;
  generate(request: GenerateRequest): Promise<string>;
  retrieve(input: {
    institutionId: string; agentId: string; agentVersionId?: string; skillId: string;
    query: string; sourceIds: string[]; revisionIds?: string[]; ingestionBatchIds?: string[];
  }): Promise<{
    chunks: RetrievedChunk[];
    citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }>;
  }>;
  callTool(input: {
    actorId: string;
    institutionId: string;
    agentId: string;
    target: "draft" | "active_version";
    skillId: string;
    toolId: string;
    toolName: string;
    input: Record<string, unknown>;
    confirmed: boolean;
    idempotencyKey?: string;
  }): Promise<McpCallResult>;
  saveRun(run: StoredSandboxRun): Promise<void>;
  loadRun(input: { actorId: string; institutionId: string; runId: string }): Promise<StoredSandboxRun | null>;
  claimMutation(input: { actorId: string; institutionId: string; runId: string; idempotencyKey: string }): Promise<StoredSandboxRun | null>;
  finishRun(run: StoredSandboxRun): Promise<void>;
  updateScenario(input: { institutionId: string; scenarioId: string; runId: string }): Promise<void>;
  appendAudit(input: {
    actorId: string;
    institutionId: string;
    runId: string;
    target: "draft" | "active_version";
    status: SandboxRunResult["status"];
    latencyMs: number;
    model: GenerationModel;
  }): Promise<void>;
};

function parseJson(text: string) {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw Object.assign(new Error("MODEL_OUTPUT_INVALID"), { code: "MODEL_OUTPUT_INVALID" });
  }
}

function publicResult(run: StoredSandboxRun): SandboxRunResult {
  const { actorId, institutionId, agentId, versionId, scenarioId, input, selectedSkillId, pendingMutation, ...result } = run;
  void actorId; void institutionId; void agentId; void versionId; void scenarioId; void input; void selectedSkillId; void pendingMutation;
  return result;
}

function safeError(error: unknown, fallbackSubsystem: SandboxSafeError["subsystem"]): SandboxSafeError {
  const candidate = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const rawCode = typeof candidate.code === "string" ? candidate.code : "SANDBOX_FAILED";
  const code = /^[A-Z0-9_]{2,80}$/.test(rawCode) ? rawCode : "SANDBOX_FAILED";
  const subsystem = code.includes("MCP") || code.startsWith("TOOL_")
    ? "mcp"
    : code.includes("EMBED") || code.includes("RETRIEVAL")
      ? "retrieval"
      : code.includes("OLLAMA") || code.includes("MODEL")
        ? "ollama"
        : fallbackSubsystem;
  const messages: Record<string, string> = {
    MODEL_OUTPUT_INVALID: "Respons model tidak sesuai format yang diwajibkan.",
    MODEL_DECISION_INVALID: "Keputusan model tidak valid.",
    PROCEDURAL_CITATION_REQUIRED: "Jawaban prosedural tidak memiliki sitasi sumber yang valid.",
    INVALID_CITATION: "Jawaban merujuk sumber di luar hasil retrieval.",
    TOOL_SCHEMA_INVALID: "Input tool tidak sesuai skema yang dipetakan.",
    TOOL_NOT_MAPPED: "Tool tidak dipetakan untuk skill yang dipilih.",
    TOOL_INACTIVE: "Tool yang dipilih tidak aktif.",
    MCP_CALL_FAILED: "Pemanggilan MCP gagal.",
    MCP_RESULT_UNKNOWN: "Hasil mutasi tidak diketahui. Verifikasi sistem eksternal sebelum tindakan berikutnya.",
  };
  return { code, message: messages[code] ?? "Sandbox tidak dapat menyelesaikan permintaan.", subsystem };
}

function traceChunks(chunks: RetrievedChunk[]) {
  return chunks.slice(0, 6).map((chunk) => ({
    chunkId: chunk.chunkId,
    sourceId: chunk.sourceId,
    title: chunk.sourceTitle,
    content: chunk.content,
    location: chunk.location,
    similarity: chunk.similarity,
  }));
}

function toolInputWithIdempotency(input: Record<string, unknown>, schema: object, idempotencyKey: string) {
  const properties = "properties" in schema && schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? schema.properties as Record<string, unknown>
    : undefined;
  return properties?.idempotencyKey ? { ...input, idempotencyKey } : input;
}

function resultStatusFromTool(result: McpCallResult): "completed" | "failed" | "unknown" {
  if (result.status === "success") return "completed";
  if (result.status === "unknown") return "unknown";
  return "failed";
}

export function createSandboxOrchestrator(ports: SandboxPorts) {
  const now = ports.now ?? Date.now;
  const newRunId = ports.newRunId ?? randomUUID;

  async function persist(run: StoredSandboxRun) {
    await ports.saveRun(run);
    if (run.target === "draft" && run.scenarioId) {
      await ports.updateScenario({ institutionId: run.institutionId, scenarioId: run.scenarioId, runId: run.runId });
    }
    await ports.appendAudit({
      actorId: run.actorId,
      institutionId: run.institutionId,
      runId: run.runId,
      target: run.target,
      status: run.status,
      latencyMs: run.latencyMs,
      model: GENERATION_MODEL,
    });
  }

  async function runSandbox(rawInput: RunSandboxInput): Promise<SandboxRunResult> {
    const input = runInputSchema.parse(rawInput);
    const startedAt = now();
    const runId = uuid.parse(newRunId());
    const loaded = await ports.loadTarget(input);
    if (loaded.institutionId !== input.institutionId || loaded.agentId !== input.agentId || loaded.agent.id !== input.agentId || loaded.agent.institutionId !== input.institutionId) {
      throw new Error("AGENT_SCOPE_MISMATCH");
    }
    if (loaded.target !== input.target || (input.target === "active_version" && (!loaded.versionId || (input.versionId && loaded.versionId !== input.versionId)))) {
      throw new Error("AGENT_VERSION_SCOPE_MISMATCH");
    }
    if (input.scenarioId && loaded.scenario?.id !== input.scenarioId) throw new Error("SCENARIO_SCOPE_MISMATCH");

    let selectedSkillId: string | null = null;
    let retrievalTrace: StoredSandboxRun["retrievalTrace"] = [];
    let toolTrace: SandboxToolTrace[] = [];
    let citations: StoredSandboxRun["citations"] = [];
    try {
      const decisionResult = await ports.generate({
        prompt: buildClassificationPrompt({ agent: loaded.agent, skills: loaded.agent.skills, tools: loaded.tools, userInput: input.input }),
        format: classificationFormat,
      });
      const decision = modelDecisionSchema.parse(parseJson(decisionResult));
      const skill = loaded.agent.skills.find((candidate) => candidate.id === decision.skillId && candidate.active);
      if (!skill) throw Object.assign(new Error("SKILL_SCOPE_MISMATCH"), { code: "MODEL_DECISION_INVALID" });
      selectedSkillId = skill.id;

      const requestedTool = decision.toolRequest
        ? loaded.tools.find((tool) => tool.skillId === skill.id && tool.name === decision.toolRequest?.name)
        : undefined;
      if (decision.toolRequest && !requestedTool) {
        toolTrace = [{ name: decision.toolRequest.name, decision: "denied", reason: "TOOL_NOT_MAPPED", input: sanitizeTrace(decision.toolRequest.input) }];
      } else if (decision.toolRequest && requestedTool && !requestedTool.active) {
        toolTrace = [{ toolId: requestedTool.id, name: requestedTool.name, decision: "denied", reason: "TOOL_INACTIVE", input: sanitizeTrace(decision.toolRequest.input) }];
      } else if (decision.toolRequest && requestedTool) {
        const validationInput = requestedTool.mutation
          ? toolInputWithIdempotency(decision.toolRequest.input, requestedTool.inputSchema, VALIDATION_IDEMPOTENCY_KEY)
          : decision.toolRequest.input;
        const validation = validateToolArguments(requestedTool.inputSchema, validationInput);
        if (!validation.valid) {
          toolTrace = [{ toolId: requestedTool.id, name: requestedTool.name, decision: "denied", reason: "TOOL_SCHEMA_INVALID", input: sanitizeTrace(decision.toolRequest.input) }];
        }
      }

      if (toolTrace[0]?.decision === "denied") {
        const reason = toolTrace[0].reason ?? "TOOL_DENIED";
        throw Object.assign(new Error(reason), { code: reason });
      }

      const retrieved = await ports.retrieve({
        institutionId: input.institutionId,
        agentId: input.agentId,
        agentVersionId: loaded.versionId ?? undefined,
        skillId: skill.id,
        query: input.input,
        sourceIds: [...new Set([...loaded.agent.knowledgeSourceIds, ...skill.knowledgeSourceIds])],
        revisionIds: loaded.revisionIds,
        ingestionBatchIds: loaded.ingestionBatchIds,
      });
      retrievalTrace = traceChunks(retrieved.chunks);

      if (decision.procedural && retrievalTrace.length === 0) {
        const completed: StoredSandboxRun = {
          runId, actorId: input.actorId, institutionId: input.institutionId, agentId: input.agentId,
          target: input.target, versionId: loaded.versionId, scenarioId: loaded.scenario?.id ?? null,
          input: input.input, selectedSkillId, pendingMutation: null, status: "completed",
          response: loaded.agent.fallbackMessage, citations: [], retrievalTrace, toolTrace,
          latencyMs: Math.max(0, now() - startedAt), error: null, assertions: null,
        };
        if (loaded.scenario) completed.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: completed });
        await persist(completed);
        return publicResult(completed);
      }

      let toolOutput: unknown;
      if (decision.toolRequest && requestedTool && toolTrace.length === 0) {
        if (requestedTool.mutation) {
          try {
            authorizeToolCall({ mapped: true, active: requestedTool.active, schemaValid: true, mutation: true, confirmed: false });
          } catch (error) {
            if (!(error instanceof Error) || error.message !== "TOOL_CONFIRMATION_REQUIRED") throw error;
          }
        } else {
          authorizeToolCall({ mapped: true, active: requestedTool.active, schemaValid: true, mutation: false, confirmed: false });
          const called = await ports.callTool({
            actorId: input.actorId, institutionId: input.institutionId, agentId: input.agentId, target: input.target,
            skillId: skill.id, toolId: requestedTool.id, toolName: requestedTool.name,
            input: decision.toolRequest.input, confirmed: false,
          });
          toolOutput = sanitizeTrace(called.result);
          toolTrace = [{
            toolId: requestedTool.id, name: requestedTool.name, decision: "called",
            input: sanitizeTrace(decision.toolRequest.input), output: toolOutput, status: called.status,
          }];
          if (called.status !== "success") throw Object.assign(new Error("MCP_CALL_FAILED"), { code: called.status === "unknown" ? "MCP_RESULT_UNKNOWN" : "MCP_CALL_FAILED" });
        }
      }

      if (decision.toolRequest && requestedTool?.mutation && toolTrace.length === 0) {
        const pending: StoredSandboxRun = {
          runId, actorId: input.actorId, institutionId: input.institutionId, agentId: input.agentId,
          target: input.target, versionId: loaded.versionId, scenarioId: loaded.scenario?.id ?? null,
          input: input.input, selectedSkillId, status: "confirmation_required",
          response: "Konfirmasi diperlukan sebelum tool mutasi dijalankan.", citations: [], retrievalTrace,
          toolTrace: [{ toolId: requestedTool.id, skillId: skill.id, name: requestedTool.name, decision: "pending", answerIntent: decision.answerIntent, input: sanitizeTrace(decision.toolRequest.input) }],
          latencyMs: Math.max(0, now() - startedAt), error: null, assertions: null,
          pendingMutation: { skillId: skill.id, tool: requestedTool, input: decision.toolRequest.input, answerIntent: decision.answerIntent, procedural: decision.procedural },
        };
        if (loaded.scenario) pending.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: pending });
        await persist(pending);
        return publicResult(pending);
      }

      const answerResult = answerSchema.parse(parseJson(await ports.generate({
        prompt: buildAnswerPrompt({
          model: GENERATION_MODEL, agent: loaded.agent, skill, input: input.input, answerIntent: decision.answerIntent,
          procedural: decision.procedural, chunks: retrievalTrace, toolOutput,
        }),
        format: answerFormat,
      })));
      const availableCitations = new Map(retrieved.citations.map((citation) => [citation.sourceId, citation]));
      if (answerResult.citedSourceIds.some((sourceId) => !availableCitations.has(sourceId))) {
        throw Object.assign(new Error("INVALID_CITATION"), { code: "INVALID_CITATION" });
      }
      citations = [...new Set(answerResult.citedSourceIds)].map((sourceId) => availableCitations.get(sourceId)!);
      if (decision.procedural && citations.length === 0) {
        throw Object.assign(new Error("PROCEDURAL_CITATION_REQUIRED"), { code: "PROCEDURAL_CITATION_REQUIRED" });
      }
      const completed: StoredSandboxRun = {
        runId, actorId: input.actorId, institutionId: input.institutionId, agentId: input.agentId,
        target: input.target, versionId: loaded.versionId, scenarioId: loaded.scenario?.id ?? null,
        input: input.input, selectedSkillId, pendingMutation: null, status: "completed",
        response: answerResult.response, citations, retrievalTrace, toolTrace,
        latencyMs: Math.max(0, now() - startedAt), error: null, assertions: null,
      };
      if (loaded.scenario) completed.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: completed });
      await persist(completed);
      return publicResult(completed);
    } catch (error) {
      if (error instanceof Error && error.message === "TOOL_CONFIRMATION_REQUIRED") {
        throw error;
      }
      const safe = safeError(error, "validation");
      const status = safe.code === "MCP_RESULT_UNKNOWN" ? "unknown" as const : "failed" as const;
      const failed: StoredSandboxRun = {
        runId, actorId: input.actorId, institutionId: input.institutionId, agentId: input.agentId,
        target: input.target, versionId: loaded.versionId, scenarioId: loaded.scenario?.id ?? null,
        input: input.input, selectedSkillId, pendingMutation: null, status,
        response: "", citations, retrievalTrace, toolTrace,
        latencyMs: Math.max(0, now() - startedAt), error: safe, assertions: null,
      };
      if (loaded.scenario) failed.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: failed });
      await persist(failed);
      return publicResult(failed);
    }
  }

  async function confirmSandboxMutation(rawInput: ConfirmSandboxMutationInput): Promise<SandboxRunResult> {
    const input = confirmationInputSchema.parse(rawInput);
    const existing = await ports.loadRun(input);
    if (!existing || existing.institutionId !== input.institutionId) throw new Error("SANDBOX_RUN_SCOPE_MISMATCH");
    if (existing.status !== "confirmation_required") return publicResult(existing);
    if (!existing.pendingMutation) throw new Error("SANDBOX_MUTATION_MISSING");

    const loaded = await ports.loadTarget({
      actorId: input.actorId,
      institutionId: input.institutionId,
      agentId: existing.agentId,
      target: existing.target,
      versionId: existing.versionId ?? undefined,
      scenarioId: existing.scenarioId ?? undefined,
      input: existing.input,
    });
    const currentTool = loaded.tools.find((tool) =>
      tool.id === existing.pendingMutation?.tool.id &&
      tool.skillId === existing.pendingMutation?.skillId &&
      tool.name === existing.pendingMutation?.tool.name,
    );
    const toolInput = currentTool
      ? toolInputWithIdempotency(existing.pendingMutation.input, currentTool.inputSchema, input.idempotencyKey)
      : existing.pendingMutation.input;
    const schemaValidation = currentTool ? validateToolArguments(currentTool.inputSchema, toolInput) : { valid: false as const };
    try {
      authorizeToolCall({
        mapped: Boolean(currentTool), active: currentTool?.active ?? false, schemaValid: schemaValidation.valid,
        mutation: currentTool?.mutation ?? true, confirmed: true, idempotencyKey: input.idempotencyKey,
      });
    } catch (error) {
      const claimed = await ports.claimMutation(input);
      if (!claimed) return publicResult((await ports.loadRun(input)) ?? existing);
      const failed: StoredSandboxRun = {
        ...claimed, status: "failed", pendingMutation: null,
        error: safeError(error, "mcp"),
        toolTrace: [{ ...existing.toolTrace[0]!, decision: "denied", reason: error instanceof Error ? error.message : "TOOL_DENIED", input: sanitizeTrace(toolInput) }],
      };
      if (loaded.scenario) failed.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: failed });
      await ports.finishRun(failed);
      await ports.appendAudit({ actorId: input.actorId, institutionId: input.institutionId, runId: failed.runId, target: failed.target, status: failed.status, latencyMs: failed.latencyMs, model: GENERATION_MODEL });
      return publicResult(failed);
    }

    const claimed = await ports.claimMutation(input);
    if (!claimed) {
      const terminal = await ports.loadRun(input);
      if (!terminal) throw new Error("SANDBOX_RUN_SCOPE_MISMATCH");
      return publicResult(terminal);
    }
    const startedAt = now();
    const called = await ports.callTool({
      actorId: input.actorId, institutionId: input.institutionId, agentId: existing.agentId, target: existing.target,
      skillId: existing.pendingMutation.skillId, toolId: currentTool!.id, toolName: currentTool!.name,
      input: toolInput, confirmed: true, idempotencyKey: input.idempotencyKey,
    });
    let status = resultStatusFromTool(called);
    const output = sanitizeTrace(called.result);
    let response = status === "completed" ? "Tool mutasi berhasil dijalankan." : existing.response;
    let citations = existing.citations;
    let finalError: SandboxSafeError | null = status === "completed" ? null : safeError(Object.assign(new Error(status === "unknown" ? "MCP_RESULT_UNKNOWN" : "MCP_CALL_FAILED"), { code: status === "unknown" ? "MCP_RESULT_UNKNOWN" : "MCP_CALL_FAILED" }), "mcp");
    if (status === "completed") {
      const skill = loaded.agent.skills.find((candidate) => candidate.id === existing.pendingMutation?.skillId)!;
      try {
        const answer = answerSchema.parse(parseJson(await ports.generate({
          prompt: buildAnswerPrompt({
            model: GENERATION_MODEL, agent: loaded.agent, skill, input: existing.input,
            answerIntent: existing.pendingMutation.answerIntent, procedural: existing.pendingMutation.procedural,
            chunks: existing.retrievalTrace, toolOutput: output,
          }),
          format: answerFormat,
        })));
        const availableCitations = new Map(existing.retrievalTrace.map((trace) => [trace.sourceId, {
          sourceId: trace.sourceId,
          title: trace.title,
          location: trace.location,
        }]));
        if (answer.citedSourceIds.some((sourceId) => !availableCitations.has(sourceId))) {
          throw Object.assign(new Error("INVALID_CITATION"), { code: "INVALID_CITATION" });
        }
        citations = [...new Set(answer.citedSourceIds)].map((sourceId) => availableCitations.get(sourceId)!);
        if (existing.pendingMutation.procedural && citations.length === 0) {
          throw Object.assign(new Error("PROCEDURAL_CITATION_REQUIRED"), { code: "PROCEDURAL_CITATION_REQUIRED" });
        }
        response = answer.response;
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        if (code === "INVALID_CITATION" || code === "PROCEDURAL_CITATION_REQUIRED") {
          status = "failed";
          response = "";
          citations = [];
          finalError = safeError(error, "validation");
        }
      }
    }
    const finalized: StoredSandboxRun = {
      ...claimed,
      status,
      response,
      citations,
      pendingMutation: null,
      toolTrace: [{
        toolId: currentTool!.id, name: currentTool!.name, decision: "called",
        input: sanitizeTrace(toolInput), output, status: called.status,
      }],
      latencyMs: claimed.latencyMs + Math.max(0, now() - startedAt),
      error: finalError,
    } as StoredSandboxRun;
    if (loaded.scenario) finalized.assertions = evaluateAssertions({ assertions: loaded.scenario.assertions, actual: finalized });
    await ports.finishRun(finalized);
    await ports.appendAudit({ actorId: input.actorId, institutionId: input.institutionId, runId: finalized.runId, target: finalized.target, status: finalized.status, latencyMs: finalized.latencyMs, model: GENERATION_MODEL });
    return publicResult(finalized);
  }

  return { runSandbox, confirmSandboxMutation };
}

let production: ReturnType<typeof createSandboxOrchestrator> | undefined;
async function productionOrchestrator() {
  if (!production) {
    const { productionSandboxPorts } = await import("./production");
    production = createSandboxOrchestrator(productionSandboxPorts);
  }
  return production;
}

export async function runSandbox(input: RunSandboxInput) {
  pendingMutationKeyFromEnv();
  return (await productionOrchestrator()).runSandbox(input);
}

export async function confirmSandboxMutation(input: ConfirmSandboxMutationInput) {
  pendingMutationKeyFromEnv();
  return (await productionOrchestrator()).confirmSandboxMutation(input);
}
