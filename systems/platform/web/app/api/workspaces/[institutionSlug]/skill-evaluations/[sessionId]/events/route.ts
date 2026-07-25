import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";

function getClient() {
  return new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });
}

export async function eventsRoute(request: NextRequest, upstream: Response): Promise<Response> {
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store, no-transform",
    },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sessionId: string }> },
) {
  const { institutionSlug, sessionId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  if (!z.string().uuid().safeParse(sessionId).success) {
    return NextResponse.json({ error: "INVALID_SESSION_ID" }, { status: 400 });
  }

  const lastEventId = request.headers.get("last-event-id") ?? undefined;

  try {
    const client = getClient();
    const upstream = await client.eventsRaw(
      membership.institutionId,
      sessionId,
      lastEventId,
    );
    return eventsRoute(request, upstream);
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
