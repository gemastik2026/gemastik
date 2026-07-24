import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";
import { evaluationCommandSchema } from "@/lib/skill-evaluations/contracts";

function getClient() {
  return new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });
}

export async function commandRoute(
  request: NextRequest,
  params: { institutionSlug: string; sessionId: string },
  deps: { client: SkillEvaluatorClient; institutionId: string },
) {
  if (!z.string().uuid().safeParse(params.sessionId).success) {
    return NextResponse.json({ error: "INVALID_SESSION_ID" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = evaluationCommandSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_COMMAND", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const idempotencyKey = request.headers.get("idempotency-key");
  const result = await deps.client.command(
    deps.institutionId,
    params.sessionId,
    parsed.data,
    idempotencyKey ?? undefined,
  );

  return NextResponse.json(result);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sessionId: string }> },
) {
  const resolved = await params;
  const { actor, membership } = await requireInstitutionAdmin(resolved.institutionSlug);

  try {
    const client = getClient();
    return commandRoute(request, resolved, {
      client,
      institutionId: membership.institutionId,
    });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
