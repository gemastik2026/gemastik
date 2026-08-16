import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AiToolDefinition } from "@/lib/ai/types";
import type { ResourceScope, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import {
  creatorTestCaseSchema,
  rejectDuplicateTestCaseIds,
  type CreatorContextItem,
  type CreatorEvaluationResult,
  type CreatorEventPayloadByType,
  type CreatorKnowledgeResult,
  type CreatorMcpResult,
  type CreatorTestCase,
  type CreatorToolName,
} from "./contracts";
import { CREATOR_TOOL_NAMES } from "./contracts";
import { execShellInputSchema } from "./workspace-contracts";
import type {
  CreatorWorkspaceManager,
  CreatorWorkspaceSnapshot,
} from "./workspace-contracts";
import type { PinnedCreatorWorkflow } from "./workflow";

export { CREATOR_TOOL_NAMES };

export type CreatorToolDefinition = AiToolDefinition;

export type CreatorScopedCall<T> = {
  actorId: string;
  scope: ResourceScope;
  signal: AbortSignal;
  input: T;
};

export type CreatorEvaluationInput = {
  targetSkillId: string | null;
  baselineRevisionId: string | null;
  workingFiles: SkillWorkingFile[];
  testCases: CreatorTestCase[];
  selectedTestCaseIds: string[];
  signal: AbortSignal;
};

export type CreatorToolPorts = {
  manager: CreatorWorkspaceManager;
  workflow: PinnedCreatorWorkflow;
  validate(input: {
    files: SkillWorkingFile[];
    actorId: string;
    scope: ResourceScope;
    sessionId: string;
    workspaceVersion: number;
    signal: AbortSignal;
  }): Promise<SkillValidationResult>;
  searchKnowledge(input: CreatorScopedCall<{ query: string }>): Promise<CreatorKnowledgeResult>;
  callReadOnlyMcp(input: CreatorScopedCall<{ qualifiedName: string; arguments: Record<string, unknown> }>): Promise<CreatorMcpResult>;
  evaluate(input: CreatorEvaluationInput): Promise<CreatorEvaluationResult[]>;
};

const askAdminInput = z.object({
  question: z.string().trim().min(1).max(8_000),
  context: z.string().trim().max(8_000).nullable().default(null),
}).strict();

const searchKnowledgeInput = z.object({
  query: z.string().trim().min(1).max(8_000),
}).strict();

const callReadOnlyMcpInput = z.object({
  qualifiedName: z.string().trim().min(1).max(240),
  arguments: z.record(z.string(), z.unknown()),
}).strict();

const defineTestCasesInput = z.object({
  testCases: z.array(creatorTestCaseSchema).min(1),
}).strict().superRefine(rejectDuplicateTestCaseIds);

const noArgumentsInput = z.object({}).strict();

const evaluationInput = z.object({
  testCaseIds: z.array(z.uuid()).default([]),
}).strict();

const readyInput = z.object({
  summary: z.string().trim().min(1).max(8_000),
  caveats: z.array(z.string().trim().min(1).max(2_000)).default([]),
}).strict();

/**
 * The schemas used by both the domain registry and the Agents SDK adapters.
 * Keeping one source of truth prevents the model-facing tool contract from
 * drifting away from the server-side validation boundary.
 */
export const creatorToolParameterSchemas = {
  ask_admin: askAdminInput,
  exec_shell: execShellInputSchema,
  search_knowledge: searchKnowledgeInput,
  call_read_only_mcp: callReadOnlyMcpInput,
  define_test_cases: defineTestCasesInput,
  run_validation: noArgumentsInput,
  run_behavioral_evaluation: evaluationInput,
  report_ready: readyInput,
} satisfies Record<CreatorToolName, z.ZodTypeAny>;

export type CreatorToolExecutionContext = {
  actorId: string;
  scope: ResourceScope;
  signal: AbortSignal;
  sessionId: string;
  workspaceVersion: number;
  snapshot: CreatorWorkspaceSnapshot;
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  target: { skillId: string | null; baselineRevisionId: string | null };
  /** Prior tool evidence in the current SDK run, used for terminal gates. */
  contextItems?: CreatorContextItem[];
};

export type CreatorToolEvent =
  | ({ type: "activity_started" } & CreatorEventPayloadByType["activity_started"])
  | ({ type: "activity_completed" } & CreatorEventPayloadByType["activity_completed"])
  | ({ type: "activity_failed" } & CreatorEventPayloadByType["activity_failed"])
  | ({ type: "working_files_changed" } & CreatorEventPayloadByType["working_files_changed"])
  | ({ type: "validation_result" } & CreatorEventPayloadByType["validation_result"])
  | ({ type: "test_cases_defined" } & CreatorEventPayloadByType["test_cases_defined"])
  | ({ type: "evaluation_result" } & CreatorEventPayloadByType["evaluation_result"])
  | ({ type: "admin_question" } & CreatorEventPayloadByType["admin_question"])
  | ({ type: "ready" } & CreatorEventPayloadByType["ready"]);

export type CreatorToolSnapshot = {
  events: CreatorToolEvent[];
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  contextItems: CreatorContextItem[];
};

export type CreatorToolExecutionResult = CreatorToolSnapshot &
  (
    | { kind: "executed"; status: "continue" }
    | { kind: "denied" | "failed"; status: "continue"; code: string; message: string }
    | { kind: "waiting_admin"; status: "waiting_admin"; question: string; context: string | null }
    | { kind: "ready"; status: "ready"; summary: string; caveats: string[] }
  );

export type CreatorToolRegistry = ReturnType<typeof createCreatorToolRegistry>;

const sensitiveKeyPattern = /authorization|cookie|password|token|secret|credential|endpoint|api[_-]?key|reasoning|thinking|header/i;
const bearerValuePattern = /\bbearer\s+[a-z0-9._~+\/-]+/gi;
const assignedSecretPattern = /\b(?:authorization|password|token|secret|credential)\s*[:=]\s*[^\s,;]+/gi;

export function sanitizeCreatorValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(bearerValuePattern, "[REDACTED]")
      .replace(assignedSecretPattern, "[REDACTED]");
  }
  if (Array.isArray(value)) return value.map(sanitizeCreatorValue);
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (sensitiveKeyPattern.test(key)) continue;
    result[key] = sanitizeCreatorValue(entry);
  }
  return result;
}

export function isAbortError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && "name" in error
    && (error as { name?: unknown }).name === "AbortError";
}

export function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Operation aborted", "AbortError");
}

export function errorCodeOf(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0 && code.length <= 120) return code;
  }
  return fallback;
}

function safeMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0 && message.length <= 2_000) {
      return sanitizeCreatorValue(message) as string;
    }
  }
  return fallback;
}

export function snapshotWorkingFiles(snapshot: CreatorWorkspaceSnapshot): SkillWorkingFile[] {
  return snapshot.files.map((file) => {
    const base: Omit<SkillWorkingFile, "origin"> = {
      id: file.id,
      path: file.path,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      checksum: file.checksum,
      isText: file.isText,
      text: file.text,
      stagedFileToken: null,
    };
    return { ...base, origin: { kind: "workspace", sessionId: "", checksum: file.checksum } };
  });
}

function toolResultItem(tool: CreatorToolName, content: Record<string, unknown>): CreatorContextItem {
  return { id: randomUUID(), kind: "tool_result", content: sanitizeCreatorValue(content) as Record<string, unknown> };
}

function toolErrorItem(tool: CreatorToolName, code: string, message: string): CreatorContextItem {
  return {
    id: randomUUID(),
    kind: "tool_error",
    content: { tool, code, message },
  };
}

function executedResult(
  ctx: CreatorToolExecutionContext,
  events: CreatorToolEvent[],
  contextItems: CreatorContextItem[],
  overrides: Partial<Pick<CreatorToolSnapshot, "validation" | "testCases" | "evaluationResults">> = {},
): CreatorToolExecutionResult {
  return {
    kind: "executed",
    status: "continue",
    events,
    validation: overrides.validation ?? ctx.validation,
    testCases: overrides.testCases ?? ctx.testCases,
    evaluationResults: overrides.evaluationResults ?? ctx.evaluationResults,
    contextItems,
  };
}

function failedResult(
  kind: "denied" | "failed",
  capability: CreatorToolName,
  code: string,
  message: string,
  events: CreatorToolEvent[],
  ctx: CreatorToolExecutionContext,
): CreatorToolExecutionResult {
  const started = events[0];
  events.push({
    type: "activity_failed",
    activityId: started?.type === "activity_started" ? started.activityId : randomUUID(),
    capability,
    title: started?.type === "activity_started" ? started.title : "Aktivitas",
    errorCode: code,
  });
  return {
    kind,
    status: "continue",
    code,
    message,
    events,
    validation: ctx.validation,
    testCases: ctx.testCases,
    evaluationResults: ctx.evaluationResults,
    contextItems: [toolErrorItem(capability, code, message)],
  };
}

function denyMcpCall(qualifiedName: string): { code: string; message: string } | null {
  if (!/^[a-z0-9-]+\/[a-zA-Z0-9._-]+$/.test(qualifiedName)) {
    return { code: "CREATOR_MCP_TOOL_NAME_INVALID", message: "Nama MCP harus berbentuk namespace/tool." };
  }
  if (/mutation|mutate/i.test(qualifiedName)) {
    return { code: "CREATOR_MCP_MUTATION_DENIED", message: "Tool MCP mutasi tidak diizinkan." };
  }
  return null;
}

export function summarizeShellCommand(command: string): string {
  const firstToken = command.trim().split(/[\s;&|]+/)[0];
  const binary = ["bash", "node", "python3", "python"].includes(firstToken)
    ? firstToken
    : "shell";
  const length = command.length;
  const category = length <= 64 ? "pendek" : length <= 256 ? "sedang" : "panjang";
  return `binary ${binary}, kategori ${category}, ${length} karakter`;
}

function shellFailureMessage(code: string): string {
  switch (code) {
    case "CREATOR_SHELL_TIMEOUT":
      return "Command melebihi batas waktu eksekusi.";
    case "CREATOR_SHELL_RESOURCE_LIMIT":
      return "Command melampaui batas resource yang diizinkan.";
    case "CREATOR_SHELL_OUTPUT_LIMIT":
      return "Output command melebihi batas yang diizinkan.";
    case "CREATOR_SHELL_UNAVAILABLE":
      return "Runtime shell tidak tersedia.";
    case "CREATOR_WORKSPACE_POLICY_DENIED":
      return "Hasil command ditolak kebijakan workspace.";
    default:
      return "Command shell gagal.";
  }
}

function shellContextSummary(outcome: Awaited<ReturnType<CreatorWorkspaceManager["executeShell"]>>) {
  const { execution, promoted, workspaceVersion, rootChecksum, errorCode } = outcome;
  return {
    tool: "exec_shell",
    exitCode: execution.exitCode,
    workspaceVersion,
    promoted,
    rootChecksum,
    stdout: execution.stdout.slice(0, 64_000),
    stderr: execution.stderr.slice(0, 64_000),
    stdoutTruncated: execution.stdoutTruncated,
    stderrTruncated: execution.stderrTruncated,
    timedOut: execution.timedOut,
    resourceLimit: execution.resourceLimit,
    errorCode,
  };
}

function shellActivityResult(outcome: Awaited<ReturnType<CreatorWorkspaceManager["executeShell"]>>) {
  const { execution, promoted, workspaceVersion, errorCode, changedPaths } = outcome;
  return {
    exitCode: execution.exitCode,
    workspaceVersion,
    promoted,
    stdoutTruncated: execution.stdoutTruncated,
    stderrTruncated: execution.stderrTruncated,
    timedOut: execution.timedOut,
    resourceLimit: execution.resourceLimit,
    errorCode,
    changedPaths,
  };
}

export function createCreatorToolRegistry(ports: CreatorToolPorts) {
  const definitions: CreatorToolDefinition[] = [
    { name: "ask_admin", description: "Tanyakan keputusan atau informasi yang dibutuhkan kepada admin.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.ask_admin) },
    { name: "exec_shell", description: "Jalankan command Bash, Node.js, atau Python 3 pada workspace sesi yang stabil. Gunakan untuk membaca, mengubah, menghapus, dan menjalankan file. Hasil hanya dipromosikan jika perintah sukses dan lolos kebijakan filesystem.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.exec_shell) },
    { name: "search_knowledge", description: "Cari dokumen Knowledge terindeks sesuai scope admin.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.search_knowledge) },
    { name: "call_read_only_mcp", description: "Panggil tool MCP yang diklasifikasikan baca-saja dengan nama namespace/tool.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.call_read_only_mcp) },
    { name: "define_test_cases", description: "Ganti seluruh daftar kasus uji dengan daftar baru beserta kriteria keberhasilannya.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.define_test_cases) },
    { name: "run_validation", description: "Validasi struktur, konten, dan checksum snapshot workspace stabil.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.run_validation) },
    { name: "run_behavioral_evaluation", description: "Jalankan evaluasi kandidat terhadap baseline untuk kasus uji terpilih. Kosongkan testCaseIds untuk menjalankan semua kasus.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.run_behavioral_evaluation) },
    { name: "report_ready", description: "Laporkan bahwa draft siap ditinjau admin beserta ringkasan dan caveat.", inputSchema: z.toJSONSchema(creatorToolParameterSchemas.report_ready) },
  ];

  async function execute(
    call: { name: CreatorToolName; arguments: unknown },
    ctx: CreatorToolExecutionContext,
  ): Promise<CreatorToolExecutionResult> {
    const argumentsValue = call.arguments ?? {};

    switch (call.name) {
      case "ask_admin": {
        const input = askAdminInput.parse(argumentsValue);
        return {
          kind: "waiting_admin",
          status: "waiting_admin",
          question: input.question,
          context: input.context,
          events: [{
            type: "admin_question",
            messageId: randomUUID(),
            question: input.question,
            context: input.context,
          }],
          validation: ctx.validation,
          testCases: ctx.testCases,
          evaluationResults: ctx.evaluationResults,
          contextItems: [],
        };
      }

      case "exec_shell": {
        checkAborted(ctx.signal);
        const input = execShellInputSchema.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "exec_shell",
          title: "Menjalankan command shell",
          detail: summarizeShellCommand(input.command),
        }];
        const outcome = await ports.manager.executeShell({
          actorId: ctx.actorId,
          scope: ctx.scope,
          sessionId: ctx.sessionId,
          expectedWorkspaceVersion: ctx.workspaceVersion,
          command: input.command,
          signal: ctx.signal,
        });
        checkAborted(ctx.signal);

        if (outcome.errorCode !== null || outcome.execution.exitCode !== 0) {
          const code = outcome.errorCode ?? "CREATOR_SHELL_COMMAND_FAILED";
          const message = shellFailureMessage(code);
          events.push({
            type: "activity_failed",
            activityId,
            capability: "exec_shell",
            title: "Menjalankan command shell",
            errorCode: code,
          });
          return {
            kind: "failed",
            status: "continue",
            code,
            message,
            events,
            validation: ctx.validation,
            testCases: ctx.testCases,
            evaluationResults: ctx.evaluationResults,
            contextItems: [
              toolResultItem("exec_shell", shellContextSummary(outcome)),
              toolErrorItem("exec_shell", code, message),
            ],
          };
        }

        if (outcome.promoted) {
          events.push({
            type: "working_files_changed",
            workspaceVersion: outcome.workspaceVersion,
            rootChecksum: outcome.rootChecksum,
            changedPaths: outcome.changedPaths,
            diff: outcome.diff,
          });
        }
        events.push({
          type: "activity_completed",
          activityId,
          capability: "exec_shell",
          title: "Menjalankan command shell",
          result: sanitizeCreatorValue(shellActivityResult(outcome)) as Record<string, unknown>,
        });
        return executedResult(ctx, events, [
          toolResultItem("exec_shell", shellContextSummary(outcome)),
        ]);
      }

      case "search_knowledge": {
        checkAborted(ctx.signal);
        const input = searchKnowledgeInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "search_knowledge",
          title: "Mencari Knowledge",
          detail: sanitizeCreatorValue(input.query.slice(0, 240)) as string,
        }];
        let result: CreatorKnowledgeResult;
        try {
          result = await ports.searchKnowledge({
            actorId: ctx.actorId,
            scope: ctx.scope,
            signal: ctx.signal,
            input: { query: input.query },
          });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "search_knowledge",
            errorCodeOf(error, "CREATOR_KNOWLEDGE_FAILED"),
            safeMessage(error, "Pencarian Knowledge gagal."),
            events,
            ctx,
          );
        }
        const citations = result.citations.map((citation) => ({ sourceId: citation.sourceId, title: citation.title }));
        events.push({
          type: "activity_completed",
          activityId,
          capability: "search_knowledge",
          title: "Mencari Knowledge",
          result: sanitizeCreatorValue({
            availability: result.availability,
            text: result.text.slice(0, 8_000),
            citations,
          }) as Record<string, unknown>,
        });
        return executedResult(ctx, events, [
          toolResultItem("search_knowledge", {
            tool: "search_knowledge",
            availability: result.availability,
            text: result.text.slice(0, 24_000),
            citations,
          }),
        ]);
      }

      case "call_read_only_mcp": {
        checkAborted(ctx.signal);
        const input = callReadOnlyMcpInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "call_read_only_mcp",
          title: "Memanggil MCP baca-saja",
          detail: input.qualifiedName,
        }];
        const denial = denyMcpCall(input.qualifiedName);
        if (denial) return failedResult("denied", "call_read_only_mcp", denial.code, denial.message, events, ctx);

        let result: CreatorMcpResult;
        try {
          result = await ports.callReadOnlyMcp({
            actorId: ctx.actorId,
            scope: ctx.scope,
            signal: ctx.signal,
            input: { qualifiedName: input.qualifiedName, arguments: input.arguments },
          });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "call_read_only_mcp",
            errorCodeOf(error, "CREATOR_MCP_FAILED"),
            safeMessage(error, "Panggilan MCP baca-saja gagal."),
            events,
            ctx,
          );
        }
        events.push({
          type: "activity_completed",
          activityId,
          capability: "call_read_only_mcp",
          title: "Memanggil MCP baca-saja",
          result: sanitizeCreatorValue({ qualifiedName: result.qualifiedName, result: result.result }) as Record<string, unknown>,
        });
        return executedResult(ctx, events, [
          toolResultItem("call_read_only_mcp", {
            tool: "call_read_only_mcp",
            qualifiedName: result.qualifiedName,
            result: sanitizeCreatorValue(result.result),
          }),
        ]);
      }

      case "define_test_cases": {
        checkAborted(ctx.signal);
        const input = defineTestCasesInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "define_test_cases",
          title: "Menyusun kasus uji",
          detail: `${input.testCases.length} kasus`,
        }];
        checkAborted(ctx.signal);
        events.push(
          {
            type: "activity_completed",
            activityId,
            capability: "define_test_cases",
            title: "Menyusun kasus uji",
            result: { testCases: input.testCases.length },
          },
          { type: "test_cases_defined", testCases: input.testCases },
        );
        return executedResult(ctx, events, [
          toolResultItem("define_test_cases", { tool: "define_test_cases", testCases: input.testCases.length }),
        ], { testCases: input.testCases });
      }

      case "run_validation": {
        checkAborted(ctx.signal);
        noArgumentsInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "run_validation",
          title: "Validasi paket",
          detail: null,
        }];
        let result: SkillValidationResult;
        try {
          result = await ports.validate({
            files: snapshotWorkingFiles(ctx.snapshot),
            actorId: ctx.actorId,
            scope: ctx.scope,
            sessionId: ctx.sessionId,
            workspaceVersion: ctx.workspaceVersion,
            signal: ctx.signal,
          });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "run_validation",
            errorCodeOf(error, "CREATOR_VALIDATION_FAILED"),
            safeMessage(error, "Validasi gagal."),
            events,
            ctx,
          );
        }
        events.push(
          {
            type: "activity_completed",
            activityId,
            capability: "run_validation",
            title: "Validasi paket",
            result: { status: result.status, errorCount: result.errors.length, warningCount: result.warnings.length },
          },
          { type: "validation_result", ...result },
        );
        return executedResult(ctx, events, [
          toolResultItem("run_validation", { tool: "run_validation", status: result.status }),
        ], { validation: result });
      }

      case "run_behavioral_evaluation": {
        checkAborted(ctx.signal);
        const input = evaluationInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "run_behavioral_evaluation",
          title: "Evaluasi perilaku",
          detail: input.testCaseIds.length > 0 ? `${input.testCaseIds.length} kasus dipilih` : "semua kasus",
        }];
        let results: CreatorEvaluationResult[];
        try {
          results = await ports.evaluate({
            targetSkillId: ctx.target.skillId,
            baselineRevisionId: ctx.target.baselineRevisionId,
            workingFiles: snapshotWorkingFiles(ctx.snapshot),
            testCases: ctx.testCases,
            selectedTestCaseIds: input.testCaseIds,
            signal: ctx.signal,
          });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "run_behavioral_evaluation",
            errorCodeOf(error, "CREATOR_EVALUATOR_FAILED"),
            safeMessage(error, "Evaluasi perilaku gagal."),
            events,
            ctx,
          );
        }
        const candidatePassed = results.filter((result) => result.comparison.candidatePassed).length;
        const improved = results.filter((result) => result.comparison.improved).length;
        events.push(
          {
            type: "activity_completed",
            activityId,
            capability: "run_behavioral_evaluation",
            title: "Evaluasi perilaku",
            result: { testCases: results.length, candidatePassed, improved },
          },
          ...results.map((result) => ({ type: "evaluation_result", ...sanitizeCreatorValue(result) as CreatorEvaluationResult }) as CreatorToolEvent),
        );
        const replacedIds = new Set(results.map((result) => result.testCaseId));
        const evaluationResults = [
          ...ctx.evaluationResults.filter((result) => !replacedIds.has(result.testCaseId)),
          ...results,
        ];
        return executedResult(ctx, events, [
          toolResultItem("run_behavioral_evaluation", { tool: "run_behavioral_evaluation", testCases: results.length, candidatePassed, improved }),
        ], { evaluationResults });
      }

      case "report_ready": {
        const input = readyInput.parse(argumentsValue);
        if (ctx.contextItems?.some((item) => item.kind === "tool_error")) {
          return {
            kind: "denied",
            status: "continue",
            code: "CREATOR_NOT_READY",
            message: "Belum siap: perbaiki kegagalan tool dan validasi ulang sebelum melaporkan siap.",
            events: [],
            validation: ctx.validation,
            testCases: ctx.testCases,
            evaluationResults: ctx.evaluationResults,
            contextItems: [toolErrorItem("report_ready", "CREATOR_NOT_READY", "Kegagalan tool sebelumnya belum dipulihkan.")],
          };
        }
        return {
          kind: "ready",
          status: "ready",
          summary: input.summary,
          caveats: input.caveats,
          events: [{ type: "ready", summary: input.summary, caveats: input.caveats }],
          validation: ctx.validation,
          testCases: ctx.testCases,
          evaluationResults: ctx.evaluationResults,
          contextItems: [],
        };
      }
    }
  }

  return { definitions, execute };
}
