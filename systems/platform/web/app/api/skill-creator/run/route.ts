import "server-only";

import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

import { serverEnv } from "@/lib/env";
import { checkOrigin } from "@/lib/gov-agent/http";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import type { ResourceScope } from "@/lib/resources/scope";
import { CreatorAuthError, resolveCreatorActor, type CreatorActorContext } from "@/lib/skill-creator/auth";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorRunRequestSchema,
  type CreatorEventEnvelope,
  type CreatorRunRequest,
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
import {
  CreatorWorkspaceError,
  type CreatorSessionInfo,
  type CreatorWorkspaceManager,
} from "@/lib/skill-creator/workspace-contracts";
import { getCreatorWorkspaceManager } from "@/lib/skill-creator/workspace-manager";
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

function stoppedEnvelope(sequence: number, operationId: string, sessionId: string): CreatorEventEnvelope {
  return {
    type: "stopped",
    reason: "admin",
    version: CREATOR_PROTOCOL_VERSION,
    eventId: randomUUID(),
    sessionId,
    sequence,
    operationId,
    createdAt: new Date().toISOString(),
  };
}

function errorEnvelope(sequence: number, operationId: string, sessionId: string, code: string): CreatorEventEnvelope {
  return {
    type: "error",
    code,
    message: "Terjadi kesalahan pada operasi Creator.",
    retryable: false,
    subsystem: "workflow",
    version: CREATOR_PROTOCOL_VERSION,
    eventId: randomUUID(),
    sessionId,
    sequence,
    operationId,
    createdAt: new Date().toISOString(),
  };
}

function creatorEventStream(input: {
  session: CreatorSessionInfo;
  request: CreatorRunRequest;
  workflow: PinnedCreatorWorkflow;
  model: CreatorModelPort;
  tools: CreatorToolRegistry;
  manager: CreatorWorkspaceManager;
  actorId: string;
  scope: ResourceScope;
  signal: AbortSignal;
}): ReadableStream<Uint8Array> {
  let sequence = 0;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of runCreatorOperation({
          session: input.session,
          request: input.request,
          workflow: input.workflow,
          model: input.model,
          tools: input.tools,
          manager: input.manager,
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
              ? stoppedEnvelope(sequence, input.request.operationId, input.request.sessionId)
              : errorEnvelope(sequence, input.request.operationId, input.request.sessionId, code),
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

  const parsed = creatorRunRequestSchema.safeParse(rawBody);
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
  const manager = getCreatorWorkspaceManager();

  let session: CreatorSessionInfo;
  try {
    checkAborted(signal);
    session = await manager.getSession({
      actorId: actor.actorId,
      scope: actor.scope,
      sessionId: creatorRequest.sessionId,
    });
    checkAborted(signal);
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return errorJson("CREATOR_ABORTED", 400);
    if (error instanceof CreatorWorkspaceError) {
      return errorJson(error.code, error.code === "CREATOR_SESSION_GONE" ? 404 : 409);
    }
    return errorJson("CREATOR_SESSION_GONE", 404);
  }

  if (session.snapshot.workspaceVersion !== creatorRequest.expectedWorkspaceVersion) {
    return errorJson("CREATOR_WORKSPACE_CONFLICT", 409);
  }

  let workflow: PinnedCreatorWorkflow;
  try {
    checkAborted(signal);
    workflow = await loadPinnedCreatorWorkflow(repository, session.workflowRevisionId, signal);
    checkAborted(signal);
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return errorJson("CREATOR_ABORTED", 400);
    if (error instanceof CreatorWorkflowError) return errorJson(error.code, 409);
    return errorJson("CREATOR_WORKFLOW_MISSING", 409);
  }

  const { model, tools } = createProductionCreatorOperation({
    actor,
    request: creatorRequest,
    workflow,
    manager,
  });

  const stream = creatorEventStream({
    session,
    request: creatorRequest,
    workflow,
    model,
    tools,
    manager,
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
