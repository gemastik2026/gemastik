import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";
import { createAdminSupabase } from "@/lib/supabase/admin";

const createSessionSchema = z.object({
  institutionId: z.string().uuid(),
  agentId: z.string().uuid(),
  skillRevisionId: z.string().uuid(),
}).strict();

function getClient() {
  return new SkillEvaluatorClient({
    baseUrl: process.env.EVALUATOR_BASE_URL ?? "http://ai-plane-evaluator:9631",
    token: process.env.EVALUATOR_TOKEN ?? "",
    signingSecret: process.env.EVALUATOR_SIGNING_SECRET ?? "",
    timeoutMs: Number(process.env.EVALUATOR_TIMEOUT_MS ?? "30000"),
  });
}

export async function createSessionRoute(
  request: NextRequest,
  params: { institutionSlug: string },
  deps: { client: SkillEvaluatorClient; institutionId: string },
) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = createSessionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  if (parsed.data.institutionId !== deps.institutionId) {
    return NextResponse.json({ error: "INSTITUTION_MISMATCH" }, { status: 403 });
  }

  const result = await deps.client.create(deps.institutionId, {
    institutionId: parsed.data.institutionId,
    agentId: parsed.data.agentId,
    skillRevisionId: parsed.data.skillRevisionId,
    callbackUrl: `${process.env.APP_URL ?? "http://localhost:3000"}/api/internal/skill-evaluations/${params.institutionSlug}/callback`,
  });

  return NextResponse.json(result, { status: 201 });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string }> },
) {
  const { institutionSlug } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  try {
    const client = getClient();
    return createSessionRoute(request, { institutionSlug }, {
      client,
      institutionId: membership.institutionId,
    });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string }> },
) {
  const { institutionSlug } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const supabase = createAdminSupabase();
  const { data: sessions, error } = await (supabase as any)
    .from("skill_evaluation_sessions")
    .select("id, agent_id, skill_revision_id, state, created_at")
    .eq("institution_id", membership.institutionId)
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: "QUERY_FAILED" }, { status: 500 });
  }

  return NextResponse.json({ sessions });
}
