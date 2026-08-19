import { createHash, randomUUID } from "node:crypto";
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
  type CreatorReadyQuality,
  type CreatorTestCase,
  type CreatorToolName,
} from "./contracts";
import { CREATOR_TOOL_NAMES } from "./contracts";
import { execShellInputSchema } from "./workspace-contracts";
import type {
  CreatorQualityLedger,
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

// Models commonly choose readable labels such as `status-check-test` for a
// case identity. The wire contract uses UUIDs so results can be joined
// safely, but the model-facing schema accepts a bounded label and we derive a
// stable UUID below. This keeps a harmless formatting choice from aborting the
// whole SDK turn with InvalidToolInputError.
const modelCreatorTestCaseSchema = z.object({
  id: z.string().trim().min(1).max(160),
  name: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(1).max(8_000),
  criteria: z.array(creatorTestCaseSchema.shape.criteria.element).min(1),
}).strip();

const defineTestCasesInput = z.object({
  testCases: z.array(modelCreatorTestCaseSchema).min(1),
  // Some models wrap the suite with harmless metadata (`id`, `name`,
  // `prompt`). Strip that envelope rather than turning a formatting choice
  // into an unrecoverable SDK InvalidToolInputError.
}).strip().superRefine(rejectDuplicateTestCaseIds);

const noArgumentsInput = z.object({}).strict();

const evaluationInput = z.object({
  testCaseIds: z.array(z.string().trim().min(1).max(160)).default([]),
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

/** Stable identity for the active behavioral contract, independent of array order. */
export function creatorTestCasesFingerprint(testCases: CreatorTestCase[]): string {
  const canonical = [...testCases]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((testCase) => ({
      id: testCase.id,
      name: testCase.name,
      prompt: testCase.prompt,
      criteria: testCase.criteria,
    }));
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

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
    | { kind: "ready"; status: "ready"; summary: string; caveats: string[]; quality: CreatorReadyQuality }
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

function creatorTestCaseIdForModel(value: string): string {
  const trimmed = value.trim();
  if (z.uuid().safeParse(trimmed).success) return trimmed;
  const hex = createHash("sha256")
    .update(`skill-creator-test-case:${trimmed}`, "utf8")
    .digest("hex")
    .slice(0, 32)
    .split("");
  // RFC 4122 version 5-style, deterministic UUID. It is only an internal
  // identity; the model may continue to refer to the original readable label.
  hex[12] = "5";
  hex[16] = ["8", "9", "a", "b"][Number.parseInt(hex[16]!, 16) % 4]!;
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20, 32).join("")}`;
}

function executedResult(
  ctx: CreatorToolExecutionContext,
  events: CreatorToolEvent[],
  contextItems: CreatorContextItem[],
  overrides: Partial<Pick<CreatorToolSnapshot, "validation" | "testCases" | "evaluationResults">> = {},
): CreatorToolExecutionResult {
  const hasOverride = (key: keyof CreatorToolSnapshot): boolean =>
    Object.prototype.hasOwnProperty.call(overrides, key);
  return {
    kind: "executed",
    status: "continue",
    events,
    validation: hasOverride("validation") ? overrides.validation ?? null : ctx.validation,
    testCases: hasOverride("testCases") ? overrides.testCases ?? [] : ctx.testCases,
    evaluationResults: hasOverride("evaluationResults") ? overrides.evaluationResults ?? [] : ctx.evaluationResults,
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
  manager?: CreatorWorkspaceManager,
): CreatorToolExecutionResult {
  manager?.recordQualityToolError?.({
    actorId: ctx.actorId,
    scope: ctx.scope,
    sessionId: ctx.sessionId,
    code,
  });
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

function qualityAuth(ctx: CreatorToolExecutionContext) {
  return { actorId: ctx.actorId, scope: ctx.scope, sessionId: ctx.sessionId };
}

function qualityLedgerFor(
  manager: CreatorWorkspaceManager,
  ctx: CreatorToolExecutionContext,
): CreatorQualityLedger {
  const stored = manager.getQualityLedger?.(qualityAuth(ctx));
  if (stored !== undefined) return stored;
  return {
    testCases: ctx.testCases,
    testFingerprint: ctx.testCases.length > 0 ? creatorTestCasesFingerprint(ctx.testCases) : null,
    validation: ctx.validation === null ? null : {
      rootChecksum: ctx.snapshot.rootChecksum,
      result: ctx.validation,
    },
    evaluation: ctx.evaluationResults.length === 0 ? null : {
      rootChecksum: ctx.snapshot.rootChecksum,
      testFingerprint: creatorTestCasesFingerprint(ctx.testCases),
      results: ctx.evaluationResults,
    },
    toolErrors: ctx.contextItems?.filter((item) => item.kind === "tool_error")
      .map((item) => String(item.content.code ?? "CREATOR_TOOL_ERROR")) ?? [],
  };
}

function qualityDenial(
  message: string,
  ctx: CreatorToolExecutionContext,
): CreatorToolExecutionResult {
  return {
    kind: "denied",
    status: "continue",
    code: "CREATOR_NOT_READY",
    message,
    events: [],
    validation: ctx.validation,
    testCases: ctx.testCases,
    evaluationResults: ctx.evaluationResults,
    // A quality-gate miss is feedback for the loop, not an unresolved tool
    // failure. Keeping it as a result lets a later validation/evaluation clear
    // the stale browser context instead of permanently poisoning readiness.
    contextItems: [toolResultItem("report_ready", {
      tool: "report_ready",
      code: "CREATOR_NOT_READY",
      message,
    })],
  };
}

function clearQualityToolErrors(manager: CreatorWorkspaceManager, ctx: CreatorToolExecutionContext): void {
  manager.clearQualityToolErrors?.(qualityAuth(ctx));
}

function skillNameFromSnapshot(ctx: CreatorToolExecutionContext): string | undefined {
  const entrypoint = ctx.snapshot.files?.find((file) => file.path.toLowerCase() === "skill.md");
  const match = entrypoint?.text?.match(/^name:\s*([^\r\n]+)$/m);
  const name = match?.[1]?.trim();
  return name && name.length <= 160 ? name : undefined;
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
          ports.manager.recordQualityToolError?.({ ...qualityAuth(ctx), code });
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
          ports.manager.invalidateQualityEvidence?.(qualityAuth(ctx));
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
        clearQualityToolErrors(ports.manager, ctx);
        return executedResult(ctx, events, [
          toolResultItem("exec_shell", shellContextSummary(outcome)),
        ], outcome.promoted ? { validation: null, evaluationResults: [] } : {});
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
            ports.manager,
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
        clearQualityToolErrors(ports.manager, ctx);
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
        if (denial) return failedResult("denied", "call_read_only_mcp", denial.code, denial.message, events, ctx, ports.manager);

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
            ports.manager,
          );
        }
        events.push({
          type: "activity_completed",
          activityId,
          capability: "call_read_only_mcp",
          title: "Memanggil MCP baca-saja",
          result: sanitizeCreatorValue({ qualifiedName: result.qualifiedName, result: result.result }) as Record<string, unknown>,
        });
        clearQualityToolErrors(ports.manager, ctx);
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
        const testCases = input.testCases.map((testCase) => ({
          ...testCase,
          id: creatorTestCaseIdForModel(testCase.id),
        }));
        const seenIds = new Set<string>();
        if (testCases.some((testCase) => {
          if (seenIds.has(testCase.id)) return true;
          seenIds.add(testCase.id);
          return false;
        })) {
          return failedResult(
            "failed",
            "define_test_cases",
            "CREATOR_TEST_CASE_IDS_DUPLICATE",
            "Setiap kasus uji harus memiliki identitas yang unik.",
            [],
            ctx,
            ports.manager,
          );
        }
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "define_test_cases",
          title: "Menyusun kasus uji",
          detail: `${testCases.length} kasus`,
        }];
        checkAborted(ctx.signal);
        events.push(
          {
            type: "activity_completed",
            activityId,
            capability: "define_test_cases",
            title: "Menyusun kasus uji",
            result: { testCases: testCases.length },
          },
          { type: "test_cases_defined", testCases },
        );
        const testFingerprint = creatorTestCasesFingerprint(testCases);
        ports.manager.replaceQualityTestCases?.({
          ...qualityAuth(ctx),
          testCases,
          testFingerprint,
        });
        clearQualityToolErrors(ports.manager, ctx);
        return executedResult(ctx, events, [
          toolResultItem("define_test_cases", { tool: "define_test_cases", testCases: testCases.length }),
        ], { testCases, evaluationResults: [] });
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
            ports.manager,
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
        ports.manager.recordQualityValidation?.({
          ...qualityAuth(ctx),
          rootChecksum: ctx.snapshot.rootChecksum,
          result,
        });
        if (result.status === "valid") clearQualityToolErrors(ports.manager, ctx);
        return executedResult(ctx, events, [
          toolResultItem("run_validation", { tool: "run_validation", status: result.status }),
        ], { validation: result });
      }

      case "run_behavioral_evaluation": {
        checkAborted(ctx.signal);
        const input = evaluationInput.parse(argumentsValue);
        if (ctx.testCases.length === 0) {
          return qualityDenial("Belum siap: susun minimal satu kasus uji sebelum menjalankan evaluasi.", ctx);
        }
        const activityId = randomUUID();
        const selectedTestCaseIds = input.testCaseIds.map(creatorTestCaseIdForModel);
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "run_behavioral_evaluation",
          title: "Evaluasi perilaku",
          detail: selectedTestCaseIds.length > 0 ? `${selectedTestCaseIds.length} kasus dipilih` : "semua kasus",
        }];
        let results: CreatorEvaluationResult[];
        try {
          results = await ports.evaluate({
            targetSkillId: ctx.target.skillId,
            baselineRevisionId: ctx.target.baselineRevisionId,
            workingFiles: snapshotWorkingFiles(ctx.snapshot),
            testCases: ctx.testCases,
            selectedTestCaseIds,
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
            ports.manager,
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
        ports.manager.recordQualityEvaluation?.({
          ...qualityAuth(ctx),
          rootChecksum: ctx.snapshot.rootChecksum,
          testFingerprint: creatorTestCasesFingerprint(ctx.testCases),
          results: evaluationResults,
        });
        clearQualityToolErrors(ports.manager, ctx);
        return executedResult(ctx, events, [
          toolResultItem("run_behavioral_evaluation", { tool: "run_behavioral_evaluation", testCases: results.length, candidatePassed, improved }),
        ], { evaluationResults });
      }

      case "report_ready": {
        const input = readyInput.parse(argumentsValue);
        const quality = qualityLedgerFor(ports.manager, ctx);
        if (quality.toolErrors.length > 0 || ctx.contextItems?.some((item) => item.kind === "tool_error")) {
          return qualityDenial("Belum siap: perbaiki kegagalan proses, lalu jalankan validasi dan pengujian ulang.", ctx);
        }
        if (quality.testCases.length === 0) {
          return qualityDenial("Belum siap: susun minimal satu kasus uji agar hasil skill dapat diperiksa.", ctx);
        }
        const currentFingerprint = creatorTestCasesFingerprint(quality.testCases);
        if (quality.testFingerprint !== currentFingerprint) {
          return qualityDenial("Belum siap: daftar kasus uji berubah dan perlu ditetapkan ulang.", ctx);
        }
        if (
          quality.validation === null
          || quality.validation.rootChecksum !== ctx.snapshot.rootChecksum
          || quality.validation.result.status !== "valid"
        ) {
          return qualityDenial("Belum siap: validasi paket belum lolos untuk draft terbaru.", ctx);
        }
        if (
          quality.evaluation === null
          || quality.evaluation.rootChecksum !== ctx.snapshot.rootChecksum
          || quality.evaluation.testFingerprint !== currentFingerprint
        ) {
          return qualityDenial("Belum siap: pengujian perilaku belum dijalankan untuk draft terbaru.", ctx);
        }
        const evaluationsByTestCase = new Map(
          quality.evaluation.results.map((result) => [result.testCaseId, result]),
        );
        const missing = quality.testCases.filter((testCase) => !evaluationsByTestCase.has(testCase.id));
        if (missing.length > 0) {
          return qualityDenial(`Belum siap: ${missing.length} kasus uji belum memiliki hasil pengujian.`, ctx);
        }
        const failed = quality.testCases.filter((testCase) => {
          const result = evaluationsByTestCase.get(testCase.id);
          return result === undefined || !result.comparison.candidatePassed;
        });
        if (failed.length > 0) {
          return qualityDenial(`Belum siap: ${failed.length} kasus uji belum lolos pada kandidat skill.`, ctx);
        }
        const readyQuality: CreatorReadyQuality = {
          ...(skillNameFromSnapshot(ctx) ? { skillName: skillNameFromSnapshot(ctx) } : {}),
          validation: "valid",
          passedTests: quality.testCases.length,
          totalTests: quality.testCases.length,
        };
        return {
          kind: "ready",
          status: "ready",
          summary: input.summary,
          caveats: input.caveats,
          quality: readyQuality,
          events: [{ type: "ready", summary: input.summary, caveats: input.caveats, quality: readyQuality }],
          validation: quality.validation.result,
          testCases: quality.testCases,
          evaluationResults: quality.evaluation.results,
          contextItems: [],
        };
      }
    }
  }

  return { definitions, execute };
}
