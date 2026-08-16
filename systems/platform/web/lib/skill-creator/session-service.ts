import "server-only";

import type { NextRequest } from "next/server";
import { z } from "zod";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import {
  downloadRevisionFiles,
  type SkillRepository,
} from "@/lib/skills/repository";
import { CREATOR_PROTOCOL_VERSION, creatorScopeSchema } from "./contracts";
import type { CreatorActorContext, CreatorScopeClaim } from "./auth";
import {
  CREATOR_WORKSPACE_LIMITS,
  creatorWorkspacePatchOperationSchema,
  type CreatorWorkspaceErrorCode,
  type CreatorWorkspaceFile,
  type CreatorWorkspaceManager,
  type CreatorWorkspaceSeedFile,
  type CreatorWorkspaceSnapshot,
  type CreatorWorkspaceTarget,
  type CreatorSessionInfo,
} from "./workspace-contracts";
import {
  loadCurrentCreatorWorkflow,
  type CreatorSessionRepository,
  type CreatorWorkflowError,
} from "./workflow";

export const CREATOR_SESSION_BODY_LIMIT_BYTES = CREATOR_WORKSPACE_LIMITS.maxPackageBytes * 2;

export type CreatorSessionErrorCode =
  | "CREATOR_TARGET_MISMATCH"
  | "CREATOR_TARGET_AGENT_INVALID"
  | "CREATOR_TARGET_SKILL_INVALID"
  | "CREATOR_TARGET_BASELINE_INVALID"
  | "CREATOR_SESSION_SNAPSHOT_REQUIRED"
  | "CREATOR_SESSION_SNAPSHOT_INVALID";

export class CreatorSessionServiceError extends Error {
  constructor(
    readonly code: CreatorSessionErrorCode,
    message = code,
  ) {
    super(message);
    this.name = "CreatorSessionServiceError";
  }
}

export function creatorSessionErrorStatus(error: CreatorSessionServiceError): number {
  switch (error.code) {
    case "CREATOR_TARGET_SKILL_INVALID":
    case "CREATOR_TARGET_BASELINE_INVALID":
      return 422;
    default:
      return 400;
  }
}

export function creatorWorkspaceErrorStatus(code: CreatorWorkspaceErrorCode): number {
  switch (code) {
    case "CREATOR_SESSION_GONE":
      return 404;
    case "CREATOR_WORKSPACE_CONFLICT":
      return 409;
    case "CREATOR_WORKSPACE_POLICY_DENIED":
      return 422;
    default:
      return 500;
  }
}

export function creatorWorkflowErrorStatus(code: CreatorWorkflowError["code"]): number {
  switch (code) {
    case "CREATOR_WORKFLOW_REVISION_MISMATCH":
      return 409;
    default:
      return 503;
  }
}

export const creatorSessionPatchFilesRequestSchema = z.object({
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  scope: creatorScopeSchema,
  expectedWorkspaceVersion: z.number().int().positive(),
  operations: z.array(creatorWorkspacePatchOperationSchema).min(1),
}).strict();

export type CreatorSessionPatchFilesRequest = z.infer<typeof creatorSessionPatchFilesRequestSchema>;

export type CreatorSessionCreateInput = {
  actor: CreatorActorContext;
  target: { agentId: string; skillId: string | null; baselineRevisionId: string | null };
  initialSnapshot: CreatorWorkspaceSnapshot | null;
  repository: CreatorSessionRepository;
  manager: Pick<CreatorWorkspaceManager, "createSession">;
};

export async function createCreatorSession(input: CreatorSessionCreateInput): Promise<CreatorSessionInfo> {
  const workflow = await loadCurrentCreatorWorkflow(input.repository);
  const seed = await materializeTargetOrRecovery(input);
  return input.manager.createSession({
    actorId: input.actor.actorId,
    scope: input.actor.scope,
    workflowRevisionId: workflow.revisionId,
    target: seed.target,
    seedFiles: seed.files,
  });
}

async function materializeTargetOrRecovery(input: CreatorSessionCreateInput): Promise<{
  target: CreatorWorkspaceTarget;
  files: CreatorWorkspaceSeedFile[];
}> {
  const { actor, repository, target } = input;

  if (actor.scope.kind === "platform" && target.agentId !== GLOBAL_AGENT_ID) {
    throw new CreatorSessionServiceError("CREATOR_TARGET_AGENT_INVALID");
  }

  const agentContext = actor.scope.kind === "institution"
    ? await repository.loadAgentContext({ scope: actor.scope, agentId: target.agentId, skillId: target.skillId })
    : null;
  if (actor.scope.kind === "institution" && agentContext === null) {
    throw new CreatorSessionServiceError("CREATOR_TARGET_AGENT_INVALID");
  }

  if (target.skillId === null) {
    if (target.baselineRevisionId !== null) {
      throw new CreatorSessionServiceError("CREATOR_TARGET_MISMATCH");
    }
    if (input.initialSnapshot === null) {
      throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_REQUIRED");
    }
    return {
      target: {
        agentId: target.agentId,
        skillId: null,
        packageId: null,
        baselineRevisionId: null,
        // A create target has no Skill row to lock. The commit RPC reserves
        // lock version 0 for this create-before-first-save boundary; the
        // agent lock version is only used to prove that the target Agent
        // exists and must not be forwarded as the Skill lock.
        expectedLockVersion: 0,
      },
      files: snapshotToSeedFiles(input.initialSnapshot),
    };
  }

  const studio = await repository.loadStudio({
    scope: actor.scope,
    agentId: target.agentId,
    skillId: target.skillId,
  });
  if (!studio) throw new CreatorSessionServiceError("CREATOR_TARGET_SKILL_INVALID");

  let packageId: string | null;
  let baselineRevisionId: string;
  let files: Array<{ storageKey: string | null; path: string; mimeType: string; byteSize: number; checksum: string }>;

  if (target.baselineRevisionId !== null) {
    const revision = await repository.loadRevision({
      scope: actor.scope,
      agentId: target.agentId,
      skillId: target.skillId,
      revisionId: target.baselineRevisionId,
    });
    if (!revision || revision.skillId !== target.skillId) {
      throw new CreatorSessionServiceError("CREATOR_TARGET_BASELINE_INVALID");
    }
    packageId = revision.packageId;
    baselineRevisionId = revision.revisionId;
    files = revision.files;
  } else {
    if (studio.revisionId === null || studio.files.length === 0) {
      throw new CreatorSessionServiceError("CREATOR_TARGET_SKILL_INVALID");
    }
    packageId = studio.packageId;
    baselineRevisionId = studio.revisionId;
    files = studio.files;
  }

  let seedFiles: CreatorWorkspaceSeedFile[];
  try {
    seedFiles = input.initialSnapshot === null
      ? await downloadRevisionFiles(repository, files)
      : snapshotToSeedFiles(input.initialSnapshot);
  } catch (error) {
    if (error instanceof Error && error.message === "STORED_REVISION_FILE_UNVERIFIED") {
      throw new CreatorSessionServiceError("CREATOR_TARGET_BASELINE_INVALID");
    }
    throw error;
  }

  return {
    target: {
      agentId: target.agentId,
      skillId: target.skillId,
      packageId,
      baselineRevisionId,
      expectedLockVersion: studio.lockVersion,
    },
    files: seedFiles,
  };
}

function snapshotToSeedFiles(snapshot: CreatorWorkspaceSnapshot): CreatorWorkspaceSeedFile[] {
  const files: CreatorWorkspaceSeedFile[] = [];
  for (const file of snapshot.files) {
    files.push({
      path: file.path,
      mimeType: file.mimeType,
      bytes: snapshotFileBytes(file),
    });
  }
  if (rootChecksum(snapshot.files) !== snapshot.rootChecksum) {
    throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
  }
  return files;
}

function snapshotFileBytes(file: CreatorWorkspaceFile): Uint8Array {
  let bytes: Uint8Array;
  if (file.isText) {
    if (file.text === null) throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
    bytes = new TextEncoder().encode(file.text);
  } else {
    if (file.contentBase64 === null) throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
    bytes = decodeStrictBase64(file.contentBase64);
  }
  if (bytes.byteLength !== file.byteSize) {
    throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
  }
  if (sha256(bytes) !== file.checksum) {
    throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
  }
  return bytes;
}

function decodeStrictBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
  }
  const bytes = Buffer.from(value, "base64");
  if (Buffer.from(bytes).toString("base64") !== value) {
    throw new CreatorSessionServiceError("CREATOR_SESSION_SNAPSHOT_INVALID");
  }
  return new Uint8Array(bytes);
}

export function bodyError(
  code: "INVALID_JSON" | "REQUEST_TOO_LARGE" | "INVALID_CONTENT_TYPE",
): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

export function bodyErrorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "INVALID_JSON";
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw bodyError("INVALID_JSON");
  }
}

export async function readJsonBody(request: NextRequest, maxBytes: number): Promise<unknown> {
  const body = request.body;
  if (body) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw bodyError("REQUEST_TOO_LARGE");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw bodyError("INVALID_JSON");
    }
    return parseJsonText(text);
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw bodyError("REQUEST_TOO_LARGE");
  }
  return parseJsonText(text);
}

export function readScopeClaimFromQuery(request: NextRequest): CreatorScopeClaim | null {
  const raw = request.nextUrl.searchParams.get("scope");
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = creatorScopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
