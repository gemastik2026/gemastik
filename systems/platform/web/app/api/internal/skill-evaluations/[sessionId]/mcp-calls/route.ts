import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requestEvaluationMcpCall } from "@/lib/skill-evaluations/mcp-bridge";

const mcpCallRequestSchema = z.object({
  institutionId: z.string().uuid(),
  agentId: z.string().uuid(),
  skillId: z.string().uuid(),
  toolName: z.string().min(1).max(120),
  arguments: z.record(z.string(), z.string()),
  confirmationToken: z.string().optional(),
  idempotencyKey: z.string().uuid().optional(),
}).strict();

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;
  if (!z.string().uuid().safeParse(sessionId).success) {
    return NextResponse.json({ error: "INVALID_SESSION_ID" }, { status: 400 });
  }

  const callbackToken = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!callbackToken) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = mcpCallRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const supabase = (await import("@/lib/supabase/admin")).createAdminSupabase();
  const { data: session, error: sessionError } = await supabase
    .from("skill_evaluation_sessions")
    .select("id, callback_token")
    .eq("id", sessionId)
    .maybeSingle();

  if (sessionError || !session) {
    return NextResponse.json({ error: "SESSION_NOT_FOUND" }, { status: 404 });
  }

  const tokenValid = await (async () => {
    try {
      const { timingSafeEqual } = await import("node:crypto");
      const expected = Buffer.from(session.callback_token);
      const actual = Buffer.from(callbackToken);
      if (expected.length !== actual.length) return false;
      return timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  })();

  if (!tokenValid) {
    return NextResponse.json({ error: "CALLBACK_TOKEN_INVALID" }, { status: 403 });
  }

  const result = await requestEvaluationMcpCall({
    sessionId,
    institutionId: parsed.data.institutionId,
    agentId: parsed.data.agentId,
    skillId: parsed.data.skillId,
    toolName: parsed.data.toolName,
    arguments: parsed.data.arguments,
    confirmationToken: parsed.data.confirmationToken,
    idempotencyKey: parsed.data.idempotencyKey,
  });

  return NextResponse.json(result);
}
