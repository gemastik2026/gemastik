import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";
import { evaluationAuditMetadata } from "@/lib/skill-evaluations/audit";
import { appendAuditEvent } from "@/lib/audit/service";
import type { Json } from "@/lib/supabase/database.types";

const confirmationSchema = z.object({
  accepted: z.boolean(),
}).strict();

function getClient() {
  return new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; confirmationId: string; sessionId: string }> },
) {
  const { institutionSlug, sessionId, confirmationId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  if (!z.string().uuid().safeParse(sessionId).success) {
    return NextResponse.json({ error: "INVALID_SESSION_ID" }, { status: 400 });
  }

  if (!z.string().uuid().safeParse(confirmationId).success) {
    return NextResponse.json({ error: "INVALID_CONFIRMATION_ID" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = confirmationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    const client = getClient();
    const status = await client.confirm(
      membership.institutionId,
      sessionId,
      confirmationId,
      parsed.data.accepted,
    );

    if (parsed.data.accepted) {
      await appendAuditEvent({
        institutionId: membership.institutionId,
        actorId: actor.id,
        action: "skill_evaluation.confirmation",
        objectType: "skill_evaluation_session",
        objectId: sessionId,
        result: "success",
        metadata: evaluationAuditMetadata({
          sessionId,
          agentId: "",
          decision: "approve",
        }) as unknown as Record<string, Json>,
      });
    }

    return new NextResponse(null, { status: status === 204 ? 204 : 200 });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
