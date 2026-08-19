import { z } from "zod";
import { normalizedSkillPathSchema } from "@/lib/skills/schema";
import type { ResourceScope, SkillValidationResult } from "@/lib/skills/types";
import type { CreatorEvaluationResult, CreatorTestCase } from "./contracts";
import type { CreatorMemorySession } from "./session";

export const CREATOR_WORKSPACE_LIMITS = {
  commandBytes: 32 * 1024,
  maxFiles: 5_000,
  maxPackageBytes: 20 * 1024 * 1024,
  maxOperationBytes: 512 * 1024 * 1024,
  cpuCores: 2,
  memoryBytes: 1 * 1024 * 1024 * 1024,
  processCount: 128,
  fileSizeBytes: 512 * 1024 * 1024,
  openFileCount: 256,
  wallTimeMs: 300_000,
  stdoutBytes: 1 * 1024 * 1024,
  stderrBytes: 1 * 1024 * 1024,
  idleMs: 30 * 60 * 1000,
  sweepMs: 5 * 60 * 1000,
} as const;

export const creatorWorkspaceFileSchema = z.object({
  id: z.uuid(),
  path: normalizedSkillPathSchema,
  mimeType: z.string().min(1).max(255),
  byteSize: z.number().int().min(0).max(CREATOR_WORKSPACE_LIMITS.maxOperationBytes),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
  isText: z.boolean(),
  text: z.string().nullable(),
  contentBase64: z.string().nullable(),
}).strict().superRefine((file, context) => {
  if (file.isText !== (file.text !== null)) {
    context.addIssue({ code: "custom", path: ["text"], message: "Konten teks tidak sesuai penanda file." });
  }
  if (!file.isText && file.contentBase64 === null) {
    context.addIssue({ code: "custom", path: ["contentBase64"], message: "File biner wajib memuat konten base64." });
  }
  if (file.isText && file.contentBase64 !== null) {
    context.addIssue({ code: "custom", path: ["contentBase64"], message: "File teks tidak boleh memuat konten base64." });
  }
  if (!file.isText && file.text !== null) {
    context.addIssue({ code: "custom", path: ["text"], message: "File biner tidak boleh memuat teks." });
  }
});

export type CreatorWorkspaceFile = z.infer<typeof creatorWorkspaceFileSchema>;

export type CreatorWorkspaceSeedFile = {
  path: string;
  mimeType: string;
  bytes: Uint8Array;
};

export const creatorWorkspacePatchOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"), path: normalizedSkillPathSchema,
    mimeType: z.string().min(1).max(255),
    text: z.string().nullable(), contentBase64: z.string().nullable(),
  }).strict(),
  z.object({
    kind: z.literal("update"), path: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/),
    mimeType: z.string().min(1).max(255),
    text: z.string().nullable(), contentBase64: z.string().nullable(),
  }).strict(),
  z.object({
    kind: z.literal("rename"), from: normalizedSkillPathSchema, to: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  z.object({
    kind: z.literal("delete"), path: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
]);

export type CreatorWorkspacePatchOperation = z.infer<typeof creatorWorkspacePatchOperationSchema>;

export const creatorWorkspaceSnapshotSchema = z.object({
  workspaceVersion: z.number().int().positive(),
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(creatorWorkspaceFileSchema).min(1).max(CREATOR_WORKSPACE_LIMITS.maxFiles),
}).strict();

export type CreatorWorkspaceSnapshot = z.infer<typeof creatorWorkspaceSnapshotSchema>;

export const creatorWorkspaceDiffSchema = z.object({
  created: z.array(normalizedSkillPathSchema),
  updated: z.array(normalizedSkillPathSchema),
  deleted: z.array(normalizedSkillPathSchema),
  renamed: z.array(z.object({
    from: normalizedSkillPathSchema,
    to: normalizedSkillPathSchema,
  }).strict()),
}).strict();

export type CreatorWorkspaceDiff = z.infer<typeof creatorWorkspaceDiffSchema>;

export const creatorWorkspaceTargetSchema = z.object({
  agentId: z.string().min(1).max(200),
  skillId: z.uuid().nullable(),
  packageId: z.uuid().nullable(),
  baselineRevisionId: z.uuid().nullable(),
  // New skills have no persisted row yet, so the lifecycle RPC uses
  // optimistic-lock version 0 for creation. Existing skills continue to use
  // their positive row lock version.
  expectedLockVersion: z.number().int().nonnegative(),
}).strict();

export type CreatorWorkspaceTarget = z.infer<typeof creatorWorkspaceTargetSchema>;

export const creatorSessionInfoSchema = z.object({
  sessionId: z.string().min(16).max(128),
  workflowRevisionId: z.uuid(),
  target: creatorWorkspaceTargetSchema,
  snapshot: creatorWorkspaceSnapshotSchema,
}).strict();

export type CreatorSessionInfo = z.infer<typeof creatorSessionInfoSchema>;

export type CreatorSessionAuth = {
  actorId: string;
  scope: ResourceScope;
  sessionId: string;
};

export type CreatorQualityLedger = {
  testCases: CreatorTestCase[];
  testFingerprint: string | null;
  validation: {
    rootChecksum: string;
    result: SkillValidationResult;
  } | null;
  evaluation: {
    rootChecksum: string;
    testFingerprint: string;
    results: CreatorEvaluationResult[];
  } | null;
  toolErrors: string[];
};

export type CreatorWorkspaceCommandOutcome = {
  execution: CreatorShellExecutionResult;
  promoted: boolean;
  workspaceVersion: number;
  snapshot: CreatorWorkspaceSnapshot;
  rootChecksum: string;
  changedPaths: string[];
  diff: CreatorWorkspaceDiff;
  errorCode: CreatorWorkspaceErrorCode | null;
};

export type CreatorStablePackage = {
  info: CreatorSessionInfo;
  files: CreatorWorkspaceSeedFile[];
};

export type CreatorWorkspaceManager = {
  createSession(input: {
    actorId: string;
    scope: ResourceScope;
    workflowRevisionId: string;
    target: CreatorWorkspaceTarget;
    seedFiles: CreatorWorkspaceSeedFile[];
  }): Promise<CreatorSessionInfo>;
  getSession(input: CreatorSessionAuth): Promise<CreatorSessionInfo>;
  /** Process-local Agents SDK history bound to the active workspace session. */
  getAgentSession?(input: CreatorSessionAuth): CreatorMemorySession;
  disposeAgentSession?(input: CreatorSessionAuth): void;
  getQualityLedger?(input: CreatorSessionAuth): CreatorQualityLedger;
  replaceQualityTestCases?(input: CreatorSessionAuth & {
    testCases: CreatorTestCase[];
    testFingerprint: string;
  }): CreatorQualityLedger;
  recordQualityValidation?(input: CreatorSessionAuth & {
    rootChecksum: string;
    result: SkillValidationResult;
  }): CreatorQualityLedger;
  recordQualityEvaluation?(input: CreatorSessionAuth & {
    rootChecksum: string;
    testFingerprint: string;
    results: CreatorEvaluationResult[];
  }): CreatorQualityLedger;
  recordQualityToolError?(input: CreatorSessionAuth & { code: string }): CreatorQualityLedger;
  clearQualityToolErrors?(input: CreatorSessionAuth): CreatorQualityLedger;
  invalidateQualityEvidence?(input: CreatorSessionAuth): CreatorQualityLedger;
  readStablePackage(input: CreatorSessionAuth & { expectedWorkspaceVersion: number }): Promise<CreatorStablePackage>;
  withStablePackage<T>(
    input: CreatorSessionAuth & { expectedWorkspaceVersion: number },
    operation: (stable: CreatorStablePackage) => Promise<T>,
  ): Promise<T>;
  executeShell(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    command: string;
    signal: AbortSignal;
  }): Promise<CreatorWorkspaceCommandOutcome>;
  applyManualPatch(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    operations: CreatorWorkspacePatchOperation[];
  }): Promise<CreatorSessionInfo>;
  stop(input: CreatorSessionAuth): Promise<void>;
  sweepExpired(now?: Date): Promise<void>;
  cleanupOrphans(now?: Date): Promise<void>;
  dispose(): void;
};

export type CreatorWorkspaceErrorCode =
  | "CREATOR_SESSION_GONE"
  | "CREATOR_WORKSPACE_CONFLICT"
  | "CREATOR_WORKSPACE_POLICY_DENIED"
  | "CREATOR_SHELL_UNAVAILABLE"
  | "CREATOR_SHELL_TIMEOUT"
  | "CREATOR_SHELL_RESOURCE_LIMIT"
  | "CREATOR_SHELL_OUTPUT_LIMIT";

export class CreatorWorkspaceError extends Error {
  constructor(
    readonly code: CreatorWorkspaceErrorCode,
    message = "Creator workspace rejected",
  ) {
    super(message);
    this.name = "CreatorWorkspaceError";
  }
}

export type CreatorShellResourceLimitKind = "cpu" | "memory" | "process" | "file" | "none";

export type CreatorShellExecutionResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  resourceLimit: CreatorShellResourceLimitKind;
};

export type CreatorShellExecutor = {
  run(input: {
    operationPath: string;
    command: string;
    signal: AbortSignal;
  }): Promise<CreatorShellExecutionResult>;
};

const utf8RoundTripIsValid = (value: string): boolean => {
  try {
    const bytes = new TextEncoder().encode(value);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes) === value;
  } catch {
    return false;
  }
};

export const execShellInputSchema = z.object({
  command: z.string(),
}).strict().superRefine((value, context) => {
  const { command } = value;
  if (command.trim() === "") {
    context.addIssue({ code: "custom", path: ["command"], message: "Command tidak boleh kosong." });
    return;
  }
  if (command.includes("\0")) {
    context.addIssue({ code: "custom", path: ["command"], message: "Command tidak boleh memuat NUL." });
    return;
  }
  if (!utf8RoundTripIsValid(command)) {
    context.addIssue({ code: "custom", path: ["command"], message: "Command bukan UTF-8 yang valid." });
    return;
  }
  if (new TextEncoder().encode(command).byteLength > CREATOR_WORKSPACE_LIMITS.commandBytes) {
    context.addIssue({ code: "custom", path: ["command"], message: `Command melebihi ${CREATOR_WORKSPACE_LIMITS.commandBytes / 1024} KiB.` });
  }
});
