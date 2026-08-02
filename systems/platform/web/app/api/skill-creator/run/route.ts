import "server-only";

import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { checkOrigin } from "@/lib/gov-agent/http";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import type { ResourceScope } from "@/lib/resources/scope";
import { sha256 } from "@/lib/skills/checksum";
import type { SkillRepository } from "@/lib/skills/repository";
import type { SkillWorkingFile } from "@/lib/skills/types";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";
import { CreatorAuthError, resolveCreatorActor, type CreatorActorContext } from "@/lib/skill-creator/auth";
import {
  creatorRequestSchema,
  type CreatorEventEnvelope,
  type CreatorRequest,
} from "@/lib/skill-creator/contracts";
import { encodeCreatorEvent } from "@/lib/skill-creator/ndjson";
import { runCreatorOperation } from "@/lib/skill-creator/orchestrator";
import { checkAborted, errorCodeOf, isAbortError } from "@/lib/skill-creator/tools";
import type { CreatorModelPort } from "@/lib/skill-creator/model";
import type { CreatorToolRegistry } from "@/lib/skill-creator/tools";
import {
  CreatorWorkflowError,
  createCreatorBootstrapRepository,
  loadPinnedCreatorWorkflow,
  type PinnedCreatorWorkflow,
} from "@/lib/skill-creator/workflow";
import { createProductionCreatorOperation } from "@/lib/skill-creator/production";

const MAX_BODY_BYTES = 24 * 1024 * 1024;

function errorJson(code: string, status: number) {
  return NextResponse.json({ error: code }, { status });
}

function authStatus(code: CreatorAuthError["code"]): number {
  return code === "CREATOR_AUTH_REQUIRED" ? 401 : 403;
}

function bodyError(code: "INVALID_JSON" | "REQUEST_TOO_LARGE"): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

function bodyErrorCode(error: unknown): string {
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

async function readJsonBody(request: NextRequest): Promise<unknown> {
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
        if (total > MAX_BODY_BYTES) {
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
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw bodyError("REQUEST_TOO_LARGE");
  }
  return parseJsonText(text);
}

async function guardTarget(
  repository: Pick<SkillRepository, "loadStudio" | "loadRevision">,
  scope: ResourceScope,
  target: { skillId: string | null; baselineRevisionId: string | null },
  signal: AbortSignal,
): Promise<{ status: number; code: string } | null> {
  if (target.skillId === null) {
    if (target.baselineRevisionId !== null) {
      return { status: 400, code: "CREATOR_TARGET_MISMATCH" };
    }
    return null;
  }

  checkAborted(signal);
  const studio = await repository.loadStudio({
    scope,
    agentId: GLOBAL_AGENT_ID,
    skillId: target.skillId,
  });
  if (!studio) return { status: 409, code: "CREATOR_TARGET_SKILL_INVALID" };

  if (target.baselineRevisionId !== null) {
    checkAborted(signal);
    const baseline = await repository.loadRevision({
      scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: target.skillId,
      revisionId: target.baselineRevisionId,
    });
    if (!baseline || baseline.skillId !== target.skillId) {
      return { status: 409, code: "CREATOR_TARGET_BASELINE_INVALID" };
    }
  }
  return null;
}

async function verifyBinaryOrigins(input: {
  repository: Pick<SkillRepository, "loadStoredFile" | "downloadObject">;
  scope: ResourceScope;
  skillId: string;
  files: SkillWorkingFile[];
  signal: AbortSignal;
}): Promise<string | null> {
  for (const file of input.files) {
    if (file.isText) continue;
    checkAborted(input.signal);
    if (file.origin.kind !== "stored") return "CREATOR_BINARY_ORIGIN_UNVERIFIED";
    const stored = await input.repository.loadStoredFile({
      scope: input.scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: input.skillId,
      fileId: file.origin.fileId,
    });
    if (
      !stored
      || stored.checksum !== file.origin.checksum
      || stored.checksum !== file.checksum
      || stored.path !== file.path
      || stored.mimeType !== file.mimeType
      || stored.byteSize !== file.byteSize
    ) {
      return "CREATOR_BINARY_ORIGIN_UNVERIFIED";
    }
    const bytes = await input.repository.downloadObject(stored.storageKey);
    if (bytes.byteLength !== file.byteSize || sha256(bytes) !== stored.checksum) {
      return "CREATOR_BINARY_ORIGIN_UNVERIFIED";
    }
  }
  return null;
}

function stoppedEnvelope(sequence: number, operationId: string): CreatorEventEnvelope {
  return {
    type: "stopped",
    reason: "admin",
    eventId: randomUUID(),
    sequence,
    operationId,
    createdAt: new Date().toISOString(),
  };
}

function errorEnvelope(sequence: number, operationId: string, code: string): CreatorEventEnvelope {
  return {
    type: "error",
    code,
    message: "Terjadi kesalahan pada operasi Creator.",
    retryable: false,
    subsystem: "workflow",
    eventId: randomUUID(),
    sequence,
    operationId,
    createdAt: new Date().toISOString(),
  };
}

function creatorEventStream(input: {
  request: CreatorRequest;
  workflow: PinnedCreatorWorkflow;
  model: CreatorModelPort;
  tools: CreatorToolRegistry;
  actorId: string;
  scope: ResourceScope;
  signal: AbortSignal;
}): ReadableStream<Uint8Array> {
  let sequence = 0;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of runCreatorOperation({
          request: input.request,
          workflow: input.workflow,
          model: input.model,
          tools: input.tools,
          signal: input.signal,
          actorId: input.actorId,
          scope: input.scope,
        })) {
          controller.enqueue(encodeCreatorEvent(event));
          sequence += 1;
        }
        controller.close();
      } catch (error) {
        const aborting = input.signal.aborted || isAbortError(error);
        const code = aborting ? "CREATOR_ABORTED" : errorCodeOf(error, "CREATOR_STREAM_FAILURE");
        const trace = sanitizeTrace({
          operationId: input.request.operationId,
          code,
        });
        if (aborting) {
          console.info("skill-creator operation aborted", trace);
        } else {
          console.error("skill-creator operation stream closed", trace);
        }
        try {
          controller.enqueue(encodeCreatorEvent(
            aborting
              ? stoppedEnvelope(sequence, input.request.operationId)
              : errorEnvelope(sequence, input.request.operationId, code),
          ));
          sequence += 1;
        } catch {
          // controller is closed; the client marks itself stopped
        }
        try {
          controller.close();
        } catch {
          // controller is already closed
        }
      }
    },
  });
}

export async function POST(request: NextRequest) {
  const signal = request.signal;

  if (!serverEnv().SKILL_CREATOR_ENABLED) {
    return errorJson("NOT_FOUND", 404);
  }

  try {
    checkOrigin(request);
  } catch {
    return errorJson("ORIGIN_REJECTED", 403);
  }

  if (signal.aborted) return errorJson("CREATOR_ABORTED", 400);

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return errorJson("INVALID_CONTENT_TYPE", 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(request);
  } catch (error) {
    const code = bodyErrorCode(error);
    return errorJson(code, code === "REQUEST_TOO_LARGE" ? 413 : 400);
  }

  const parsed = creatorRequestSchema.safeParse(rawBody);
  if (!parsed.success) return errorJson("CREATOR_REQUEST_INVALID", 400);
  const creatorRequest = parsed.data;

  let actor: CreatorActorContext;
  try {
    actor = await resolveCreatorActor(creatorRequest.scope);
  } catch (error) {
    if (error instanceof CreatorAuthError) return errorJson(error.code, authStatus(error.code));
    return errorJson("CREATOR_AUTH_REQUIRED", 401);
  }

  const repository = createCreatorBootstrapRepository();

  let workflow: PinnedCreatorWorkflow;
  try {
    checkAborted(signal);
    workflow = await loadPinnedCreatorWorkflow(repository, creatorRequest.workflowRevisionId, signal);
    checkAborted(signal);
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return errorJson("CREATOR_ABORTED", 400);
    if (error instanceof CreatorWorkflowError) return errorJson(error.code, 409);
    return errorJson("CREATOR_WORKFLOW_MISSING", 409);
  }

  const targetGuard = await guardTarget(
    repository,
    actor.scope,
    creatorRequest.target,
    signal,
  );
  if (targetGuard) return errorJson(targetGuard.code, targetGuard.status);

  const originCode = await verifyBinaryOrigins({
    repository,
    scope: actor.scope,
    skillId: creatorRequest.target.skillId ?? workflow.skillId,
    files: creatorRequest.workingFiles,
    signal,
  });
  if (originCode) return errorJson(originCode, 409);

  const validation = validateSkillWorkingFiles(creatorRequest.workingFiles);
  if (validation.status === "invalid") return errorJson("CREATOR_WORKING_TREE_INVALID", 409);

  const { model, tools } = createProductionCreatorOperation({
    actor,
    request: creatorRequest,
    workflow,
  });

  const stream = creatorEventStream({
    request: creatorRequest,
    workflow,
    model,
    tools,
    actorId: actor.actorId,
    scope: actor.scope,
    signal,
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
