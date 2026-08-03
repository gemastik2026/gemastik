import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { checkOrigin } from "@/lib/gov-agent/http";
import {
  CreatorAuthError,
  creatorAuthErrorStatus,
  resolveCreatorActor,
} from "@/lib/skill-creator/auth";
import {
  creatorWorkspaceErrorStatus,
  readScopeClaimFromQuery,
} from "@/lib/skill-creator/session-service";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import { getCreatorWorkspaceManager } from "@/lib/skill-creator/workspace-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorJson(code: string, status: number) {
  return NextResponse.json({ error: code }, { status });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sessionId: string }> },
) {
  if (!serverEnv().SKILL_CREATOR_ENABLED) return errorJson("NOT_FOUND", 404);

  try {
    checkOrigin(request);
  } catch {
    return errorJson("ORIGIN_REJECTED", 403);
  }

  const claim = readScopeClaimFromQuery(request);
  if (!claim) return errorJson("CREATOR_SCOPE_REQUIRED", 400);

  let actor;
  try {
    actor = await resolveCreatorActor(claim);
  } catch (error) {
    if (error instanceof CreatorAuthError) return errorJson(error.code, creatorAuthErrorStatus(error.code));
    return errorJson("CREATOR_AUTH_REQUIRED", 401);
  }

  const { sessionId } = await context.params;
  try {
    const info = await getCreatorWorkspaceManager().getSession({
      actorId: actor.actorId,
      scope: actor.scope,
      sessionId,
    });
    return NextResponse.json(info);
  } catch (error) {
    if (error instanceof CreatorWorkspaceError) {
      return errorJson(error.code, creatorWorkspaceErrorStatus(error.code));
    }
    return errorJson("INTERNAL_ERROR", 500);
  }
}
