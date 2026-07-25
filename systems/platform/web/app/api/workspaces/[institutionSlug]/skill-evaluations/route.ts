import "server-only";

import { createHmac } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";
import { mintEvaluationCallbackToken } from "@/lib/skill-evaluations/callback-token";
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

function getCallbackSecret(): string {
  return process.env.EVALUATOR_CALLBACK_SECRET ?? process.env.EVALUATOR_SIGNING_SECRET ?? "";
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string }> },
) {
  const { institutionSlug } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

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

  if (parsed.data.institutionId !== membership.institutionId) {
    return NextResponse.json({ error: "INSTITUTION_MISMATCH" }, { status: 403 });
  }

  try {
    const client = getClient();
    const appUrl = process.env.APP_URL ?? "http://localhost:3000";
    const result = await client.create(parsed.data.institutionId, {
      institutionId: parsed.data.institutionId,
      agentId: parsed.data.agentId,
      skillRevisionId: parsed.data.skillRevisionId,
      callbackUrl: `${appUrl}/api/internal/skill-evaluations/{sessionId}/turns`,
    });

    const callbackSecret = getCallbackSecret();
    const workspaceKey = parsed.data.institutionId;
    const expiresAt = Date.now() + 3600_000;

    const callbackToken = mintEvaluationCallbackToken(
      {
        sessionId: result.sessionId,
        institutionId: parsed.data.institutionId,
        agentId: parsed.data.agentId,
        skillId: parsed.data.skillRevisionId,
        sourceRevisionId: parsed.data.skillRevisionId,
        workspaceKey,
        expiresAt,
      },
      callbackSecret,
    );

    const mcpConfirmationSecret = createHmac("sha256", callbackSecret)
      .update(`mcp-confirmation:${parsed.data.agentId}:${result.sessionId}`)
      .digest("hex");

    const supabase = createAdminSupabase();
    const { error: insertError } = await supabase
      .from("skill_evaluation_sessions")
      .insert({
        id: result.sessionId,
        institution_id: parsed.data.institutionId,
        agent_id: parsed.data.agentId,
        skill_revision_id: parsed.data.skillRevisionId,
        state: "created",
        callback_token: callbackToken,
        callback_secret: callbackSecret,
        mcp_confirmation_secret: mcpConfirmationSecret,
        classification_revision: 0,
        workspace_key: workspaceKey,
        expires_at: new Date(expiresAt).toISOString(),
      });

    if (insertError) {
      console.error("Failed to persist evaluation session:", insertError);
    }

    return NextResponse.json(result, { status: 201 });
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
