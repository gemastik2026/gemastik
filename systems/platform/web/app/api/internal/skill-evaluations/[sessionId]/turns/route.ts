import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyEvaluationCallbackToken } from "@/lib/skill-evaluations/callback-token";
import { runEvaluationTurn, type RunEvaluationTurnInput } from "@/lib/gov-agent/evaluation";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import { runGovAgentTurn } from "@/lib/gov-agent/turn-runner";
import { dispatchMutation } from "@/lib/gov-agent/mutation-dispatch";
import { seededConversationSession } from "@/lib/gov-agent/conversation-session";

const turnRequestBodySchema = z.object({
  runId: z.string().uuid(),
  caseId: z.string().uuid(),
  repetition: z.number().int().min(1).max(5),
  configuration: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("without_skill"), manifest: z.null() }),
    z.object({ kind: z.literal("with_skill"), manifest: z.record(z.string(), z.unknown()) }),
  ]),
  prompt: z.string().min(1).max(8000),
  inputIds: z.array(z.string().uuid()).max(10),
  seed: z.number().int().nullable(),
  history: z.array(z.object({ role: z.string(), content: z.string() })),
  toolResult: z.record(z.string(), z.unknown()).nullable(),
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

  const supabase = (await import("@/lib/supabase/admin")).createAdminSupabase();
  const { data: session, error: sessionError } = await supabase
    .from("skill_evaluation_sessions")
    .select("id, callback_secret")
    .eq("id", sessionId)
    .maybeSingle();

  if (sessionError || !session) {
    return NextResponse.json({ error: "SESSION_NOT_FOUND" }, { status: 404 });
  }

  if (!session.callback_secret) {
    return NextResponse.json({ error: "CALLBACK_SECRET_MISSING" }, { status: 500 });
  }

  let claims: ReturnType<typeof verifyEvaluationCallbackToken>;
  try {
    claims = verifyEvaluationCallbackToken(callbackToken, session.callback_secret);
  } catch (err) {
    const code = err instanceof Error ? err.message : "CALLBACK_TOKEN_INVALID";
    return NextResponse.json({ error: code }, { status: 403 });
  }

  if (claims.sessionId !== sessionId) {
    return NextResponse.json({ error: "CALLBACK_TOKEN_SESSION_MISMATCH" }, { status: 403 });
  }

  const cookie = request.headers.get("cookie");
  if (cookie) {
    return NextResponse.json({ error: "AUTHENTICATION_REJECTED" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = turnRequestBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    const result = await runEvaluationTurn(
      {
        sessionId,
        runId: parsed.data.runId,
        caseId: parsed.data.caseId,
        repetition: parsed.data.repetition,
        configuration: parsed.data.configuration,
        prompt: parsed.data.prompt,
        inputIds: parsed.data.inputIds,
        seed: parsed.data.seed,
        history: parsed.data.history,
        toolResult: parsed.data.toolResult,
      },
      {
        workflow: {
          executeTurn: async (workflowInput) => {
            const input = workflowInput as {
              prompt: string;
              history: Array<{ role: string; content: string }>;
              sessionId: string;
              runId: string;
            };
            const live = await loadLiveGovAgent("", "");
            const session = seededConversationSession(input.sessionId, input.history);
            const boundary = await runGovAgentTurn({
              gateState: null,
              runState: null,
              turn: { type: "message", text: input.prompt, attachmentIds: [] },
              live,
              conversationId: input.sessionId,
              correlationId: input.runId,
              signal: AbortSignal.timeout(120_000),
              attachments: [],
              deps: {
                dispatch: dispatchMutation,
                listLinkedFormAttachments: async () => [],
                loadHistory: async () => [],
                session,
              },
            });
            return {
              publicState: boundary.publicState,
              events: boundary.events,
              messages: boundary.messages,
            };
          },
        },
        validateManifest: async () => true,
        loadProductionConfig: async () => {
          const live = await loadLiveGovAgent("", "");
          const supabase = (await import("@/lib/supabase/admin")).createAdminSupabase();
          const { data: activeTools } = await supabase
            .from("mcp_tools")
            .select("name")
            .eq("is_active", true)
            .order("name");

          const { data: knowledgeRows } = await supabase
            .from("lightrag_document_mappings")
            .select("source_id")
            .eq("agent_id", live.agentId)
            .eq("institution_id", live.institutionId)
            .eq("state", "serving");

          return {
            model: "qwen3:14b",
            knowledgeScopes: (knowledgeRows ?? []).map((k) => k.source_id),
            mcpMappings: (activeTools ?? []).map((t) => ({
              toolName: t.name,
              mutation: false,
            })),
            runtimePolicy: {},
          };
        },
      },
    );

    const safeResult = stripModelThinking(result);

    return NextResponse.json(safeResult);
  } catch (err) {
    const correlationId = crypto.randomUUID();
    return NextResponse.json(
      { error: "INTERNAL_ERROR", correlationId },
      { status: 500 },
    );
  }
}

function stripModelThinking(value: object): object {
  const record = value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (key === "thinking" || key === "reasoning") continue;
    const val = record[key];
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      cleaned[key] = stripModelThinking(val as object);
    } else {
      cleaned[key] = val;
    }
  }
  return cleaned;
}
