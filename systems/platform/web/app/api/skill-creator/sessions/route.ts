import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { checkOrigin } from "@/lib/gov-agent/http";
import { creatorSessionCreateRequestSchema } from "@/lib/skill-creator/contracts";
import {
  CreatorAuthError,
  creatorAuthErrorStatus,
  resolveCreatorActor,
} from "@/lib/skill-creator/auth";
import {
  CREATOR_SESSION_BODY_LIMIT_BYTES,
  CreatorSessionServiceError,
  bodyErrorCode,
  createCreatorSession,
  creatorSessionErrorStatus,
  creatorWorkflowErrorStatus,
  creatorWorkspaceErrorStatus,
  readJsonBody,
} from "@/lib/skill-creator/session-service";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import { getCreatorWorkspaceManager } from "@/lib/skill-creator/workspace-manager";
import {
  CreatorWorkflowError,
  createCreatorBootstrapRepository,
} from "@/lib/skill-creator/workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorJson(code: string, status: number) {
  return NextResponse.json({ error: code }, { status });
}

export async function POST(request: NextRequest) {
  if (!serverEnv().SKILL_CREATOR_ENABLED) return errorJson("NOT_FOUND", 404);

  try {
    checkOrigin(request);
  } catch {
    return errorJson("ORIGIN_REJECTED", 403);
  }

  const contentType = (request.headers.get("content-type") ?? "").trim().toLowerCase();
  if (contentType.split(";")[0] !== "application/json") {
    return errorJson("INVALID_CONTENT_TYPE", 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(request, CREATOR_SESSION_BODY_LIMIT_BYTES);
  } catch (error) {
    const code = bodyErrorCode(error);
    return errorJson(code, code === "REQUEST_TOO_LARGE" ? 413 : 400);
  }

  const parsed = creatorSessionCreateRequestSchema.safeParse(rawBody);
  if (!parsed.success) return errorJson("CREATOR_SESSION_REQUEST_INVALID", 400);
  const { scope, target, initialSnapshot } = parsed.data;

  let actor;
  try {
    actor = await resolveCreatorActor(scope);
  } catch (error) {
    if (error instanceof CreatorAuthError) return errorJson(error.code, creatorAuthErrorStatus(error.code));
    return errorJson("CREATOR_AUTH_REQUIRED", 401);
  }

  try {
    const info = await createCreatorSession({
      actor,
      target,
      initialSnapshot,
      repository: createCreatorBootstrapRepository(),
      manager: getCreatorWorkspaceManager(),
    });
    return NextResponse.json(info, { status: 201 });
  } catch (error) {
    if (error instanceof CreatorSessionServiceError) {
      return errorJson(error.code, creatorSessionErrorStatus(error));
    }
    if (error instanceof CreatorWorkflowError) {
      return errorJson(error.code, creatorWorkflowErrorStatus(error.code));
    }
    if (error instanceof CreatorWorkspaceError) {
      return errorJson(error.code, creatorWorkspaceErrorStatus(error.code));
    }
    return errorJson("INTERNAL_ERROR", 500);
  }
}
