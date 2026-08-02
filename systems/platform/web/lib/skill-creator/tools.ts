import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AiToolDefinition } from "@/lib/ai/types";
import { normalizedSkillPathSchema } from "@/lib/skills/schema";
import {
  creatorFileOperationSchema,
  creatorTestCaseSchema,
  rejectDuplicateTestCaseIds,
  type CreatorContextItem,
  type CreatorEvaluationResult,
  type CreatorEventPayloadByType,
  type CreatorFileOperation,
  type CreatorKnowledgeResult,
  type CreatorMcpResult,
  type CreatorSandboxResult,
  type CreatorTestCase,
  type CreatorToolName,
} from "./contracts";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type {
  ResourceScope,
  SkillValidationResult,
  SkillWorkingFile,
} from "@/lib/skills/types";
import type { CreatorFileOperationResult } from "./file-operations";

export const CREATOR_TOOL_NAMES = [
  "ask_admin",
  "read_working_files",
  "apply_working_file_operations",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "run_closed_sandbox_check",
  "report_ready",
] as const;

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

export type CreatorSandboxInput = {
  workingFiles: SkillWorkingFile[];
  argv: string[];
  inputFiles: Array<{ path: string; text: string }>;
  signal: AbortSignal;
};

export type CreatorToolPorts = {
  applyFiles(input: { files: SkillWorkingFile[]; operations: CreatorFileOperation[]; signal: AbortSignal }): Promise<CreatorFileOperationResult>;
  validate(input: { files: SkillWorkingFile[]; signal: AbortSignal }): Promise<SkillValidationResult>;
  searchKnowledge(input: CreatorScopedCall<{ query: string }>): Promise<CreatorKnowledgeResult>;
  callReadOnlyMcp(input: CreatorScopedCall<{ qualifiedName: string; arguments: Record<string, unknown> }>): Promise<CreatorMcpResult>;
  evaluate(input: CreatorEvaluationInput): Promise<CreatorEvaluationResult[]>;
  runSandbox(input: CreatorSandboxInput): Promise<CreatorSandboxResult>;
};

const askAdminInput = z.object({
  question: z.string().trim().min(1).max(8_000),
  context: z.string().trim().max(8_000).nullable().default(null),
}).strict();

const readFilesInput = z.object({
  paths: z.array(normalizedSkillPathSchema).default([]),
}).strict();

const applyFilesInput = z.object({
  operations: z.array(creatorFileOperationSchema).min(1),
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

const sandboxInput = z.object({
  argv: z.array(z.string().min(1).max(4_096)).min(2).max(64),
  inputFiles: z.array(z.object({
    path: normalizedSkillPathSchema,
    text: z.string().max(1_048_576),
  }).strict()).default([]),
}).strict();

const readyInput = z.object({
  summary: z.string().trim().min(1).max(8_000),
  caveats: z.array(z.string().trim().min(1).max(2_000)).default([]),
}).strict();

export type CreatorToolExecutionContext = {
  actorId: string;
  scope: ResourceScope;
  signal: AbortSignal;
  files: SkillWorkingFile[];
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  target: { skillId: string | null; baselineRevisionId: string | null };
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
  files: SkillWorkingFile[];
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

function findFile(files: SkillWorkingFile[], path: string): SkillWorkingFile | undefined {
  const key = path.toLocaleLowerCase("en-US");
  return files.find((entry) => entry.path.toLocaleLowerCase("en-US") === key);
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
  overrides: Partial<Pick<CreatorToolSnapshot, "files" | "validation" | "testCases" | "evaluationResults">> = {},
): CreatorToolExecutionResult {
  return {
    kind: "executed",
    status: "continue",
    events,
    files: overrides.files ?? ctx.files,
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
    files: ctx.files,
    validation: ctx.validation,
    testCases: ctx.testCases,
    evaluationResults: ctx.evaluationResults,
    contextItems: [toolErrorItem(capability, code, message)],
  };
}

function denyFileOperations(
  operations: CreatorFileOperation[],
  files: SkillWorkingFile[],
): { code: string; message: string } | null {
  for (const operation of operations) {
    if (operation.kind === "delete" && operation.path === SKILL_ENTRYPOINT) {
      return { code: "CREATOR_SKILL_ENTRYPOINT_REQUIRED", message: "SKILL.md tidak dapat dihapus." };
    }
    if (operation.kind === "rename" && operation.from === SKILL_ENTRYPOINT) {
      return { code: "CREATOR_SKILL_ENTRYPOINT_REQUIRED", message: "SKILL.md tidak dapat diubah namanya." };
    }
    const path = operation.kind === "rename" ? operation.from : operation.path;
    const target = findFile(files, path);
    if (target && !target.isText) {
      return { code: "CREATOR_BINARY_EDIT_DENIED", message: `Operasi menargetkan file biner ${path}.` };
    }
  }
  return null;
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

function denySandboxArgv(argv: string[]): { code: string; message: string } | null {
  for (const entry of argv) {
    if (entry.startsWith("/") || entry.split("/").includes("..")) {
      return { code: "CREATOR_SANDBOX_ARGV_DENIED", message: "Argumen sandbox memuat path absolut atau traversal." };
    }
  }
  return null;
}

function changedPathsOf(operations: CreatorFileOperation[]): string[] {
  const paths = new Set<string>();
  for (const operation of operations) {
    if (operation.kind === "rename") {
      paths.add(operation.from);
      paths.add(operation.to);
    } else {
      paths.add(operation.path);
    }
  }
  return [...paths];
}

function operationCounts(operations: CreatorFileOperation[]) {
  return {
    created: operations.filter((operation) => operation.kind === "create").length,
    updated: operations.filter((operation) => operation.kind === "update").length,
    renamed: operations.filter((operation) => operation.kind === "rename").length,
    deleted: operations.filter((operation) => operation.kind === "delete").length,
  };
}

function projectFile(file: SkillWorkingFile, withText: boolean) {
  return {
    path: file.path,
    mimeType: file.mimeType,
    byteSize: file.byteSize,
    checksum: file.checksum,
    isText: file.isText,
    text: withText && file.isText && file.text !== null ? file.text.slice(0, 64_000) : null,
  };
}

export function createCreatorToolRegistry(ports: CreatorToolPorts) {
  const definitions: CreatorToolDefinition[] = [
    { name: "ask_admin", description: "Tanyakan keputusan atau informasi yang dibutuhkan kepada admin.", inputSchema: z.toJSONSchema(askAdminInput) },
    { name: "read_working_files", description: "Baca isi dan metadata file dalam working package. Kosongkan paths untuk membaca metadata seluruh file.", inputSchema: z.toJSONSchema(readFilesInput) },
    { name: "apply_working_file_operations", description: "Terapkan operasi create, update, rename, atau delete pada working package secara atomik. Operasi pada file biner atau penghapusan/rename SKILL.md ditolak.", inputSchema: z.toJSONSchema(applyFilesInput) },
    { name: "search_knowledge", description: "Cari dokumen Knowledge terindeks sesuai scope admin.", inputSchema: z.toJSONSchema(searchKnowledgeInput) },
    { name: "call_read_only_mcp", description: "Panggil tool MCP yang diklasifikasikan baca-saja dengan nama namespace/tool.", inputSchema: z.toJSONSchema(callReadOnlyMcpInput) },
    { name: "define_test_cases", description: "Ganti seluruh daftar kasus uji dengan daftar baru beserta kriteria keberhasilannya.", inputSchema: z.toJSONSchema(defineTestCasesInput) },
    { name: "run_validation", description: "Validasi struktur, konten, dan checksum working package.", inputSchema: z.toJSONSchema(noArgumentsInput) },
    { name: "run_behavioral_evaluation", description: "Jalankan evaluasi kandidat terhadap baseline untuk kasus uji terpilih. Kosongkan testCaseIds untuk menjalankan semua kasus.", inputSchema: z.toJSONSchema(evaluationInput) },
    { name: "run_closed_sandbox_check", description: "Periksa skrip paket dalam sandbox tertutup tanpa kredensial, network, atau akses host.", inputSchema: z.toJSONSchema(sandboxInput) },
    { name: "report_ready", description: "Laporkan bahwa draft siap ditinjau admin beserta ringkasan dan caveat.", inputSchema: z.toJSONSchema(readyInput) },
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
          files: ctx.files,
          validation: ctx.validation,
          testCases: ctx.testCases,
          evaluationResults: ctx.evaluationResults,
          contextItems: [],
        };
      }

      case "read_working_files": {
        checkAborted(ctx.signal);
        const input = readFilesInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "read_working_files",
          title: "Membaca working package",
          detail: input.paths.length > 0 ? input.paths.slice(0, 20).join(", ").slice(0, 8_000) : null,
        }];
        const selected = input.paths.length === 0
          ? ctx.files
          : input.paths.map((path) => findFile(ctx.files, path)).filter((entry): entry is SkillWorkingFile => entry !== undefined);
        const missing = input.paths.length === 0
          ? []
          : input.paths.filter((path) => findFile(ctx.files, path) === undefined);
        checkAborted(ctx.signal);
        events.push({
          type: "activity_completed",
          activityId,
          capability: "read_working_files",
          title: "Membaca working package",
          result: {
            files: selected.map((entry) => projectFile(entry, input.paths.length > 0)),
            missingPaths: missing,
          },
        });
        return executedResult(ctx, events, [
          toolResultItem("read_working_files", { tool: "read_working_files", fileCount: selected.length, missingPaths: missing }),
        ]);
      }

      case "apply_working_file_operations": {
        checkAborted(ctx.signal);
        const input = applyFilesInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "apply_working_file_operations",
          title: "Memperbarui paket Skill",
          detail: `${input.operations.length} operasi`,
        }];
        const denial = denyFileOperations(input.operations, ctx.files);
        if (denial) return failedResult("denied", "apply_working_file_operations", denial.code, denial.message, events, ctx);

        let result: CreatorFileOperationResult;
        try {
          result = await ports.applyFiles({ files: ctx.files, operations: input.operations, signal: ctx.signal });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "apply_working_file_operations",
            errorCodeOf(error, "CREATOR_FILE_OPERATION_FAILED"),
            safeMessage(error, "Operasi file ditolak."),
            events,
            ctx,
          );
        }

        events.push(
          {
            type: "activity_completed",
            activityId,
            capability: "apply_working_file_operations",
            title: "Memperbarui paket Skill",
            result: operationCounts(input.operations),
          },
          {
            type: "working_files_changed",
            operations: result.operations,
            rootChecksum: result.rootChecksum,
            changedPaths: changedPathsOf(input.operations),
          },
        );
        return executedResult(ctx, events, [
          toolResultItem("apply_working_file_operations", { tool: "apply_working_file_operations", operations: input.operations.length }),
        ], { files: result.files, validation: result.validation });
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
          result = await ports.validate({ files: ctx.files, signal: ctx.signal });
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
            workingFiles: ctx.files,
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

      case "run_closed_sandbox_check": {
        checkAborted(ctx.signal);
        const input = sandboxInput.parse(argumentsValue);
        const activityId = randomUUID();
        const events: CreatorToolEvent[] = [{
          type: "activity_started",
          activityId,
          capability: "run_closed_sandbox_check",
          title: "Cek sandbox tertutup",
          detail: input.argv[0],
        }];
        const denial = denySandboxArgv(input.argv);
        if (denial) return failedResult("denied", "run_closed_sandbox_check", denial.code, denial.message, events, ctx);

        let result: CreatorSandboxResult;
        try {
          result = await ports.runSandbox({
            workingFiles: ctx.files,
            argv: input.argv,
            inputFiles: input.inputFiles,
            signal: ctx.signal,
          });
          checkAborted(ctx.signal);
        } catch (error) {
          if (ctx.signal.aborted || isAbortError(error)) throw error;
          return failedResult(
            "failed",
            "run_closed_sandbox_check",
            errorCodeOf(error, "CREATOR_SANDBOX_FAILED"),
            safeMessage(error, "Sandbox check gagal."),
            events,
            ctx,
          );
        }
        events.push({
          type: "activity_completed",
          activityId,
          capability: "run_closed_sandbox_check",
          title: "Cek sandbox tertutup",
          result: sanitizeCreatorValue({
            requestId: result.requestId,
            status: result.status,
            exitCode: result.exitCode,
            errorCode: result.errorCode,
            stdout: result.stdout.slice(0, 4_000),
            stderr: result.stderr.slice(0, 4_000),
          }) as Record<string, unknown>,
        });
        return executedResult(ctx, events, [
          toolResultItem("run_closed_sandbox_check", {
            tool: "run_closed_sandbox_check",
            status: result.status,
            exitCode: result.exitCode,
            errorCode: result.errorCode,
          }),
        ]);
      }

      case "report_ready": {
        const input = readyInput.parse(argumentsValue);
        return {
          kind: "ready",
          status: "ready",
          summary: input.summary,
          caveats: input.caveats,
          events: [{ type: "ready", summary: input.summary, caveats: input.caveats }],
          files: ctx.files,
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
