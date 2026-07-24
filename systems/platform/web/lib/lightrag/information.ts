import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { deriveWorkspaceKey } from "./keys";
import { LightRagClient } from "./client";
import { projectCitations as defaultProjectCitations } from "./citations";

type Citation = {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
};

export async function answerInformation(input: {
  query: string;
  institutionId: string;
  agentId: string;
  signal: AbortSignal;
  onCitation(citation: Citation): void;
  onToken(delta: string): void;
  client?: LightRagClient;
  projectCitations?: typeof defaultProjectCitations;
}) {
  const env = serverEnv();
  const workspaceKey = deriveWorkspaceKey({
    secret: env.LIGHTRAG_WORKSPACE_SECRET,
    institutionId: input.institutionId,
    agentId: input.agentId,
  });
  const client = input.client ?? new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 20_000,
  });
  const citationGate = input.projectCitations ?? defaultProjectCitations;
  let citations: Citation[] | null = null;
  let text = "";
  for await (const event of client.queryStream(workspaceKey, input.query, input.signal)) {
    if (event.type === "references") {
      citations = event.references.length === 0
        ? []
        : await citationGate(createAdminSupabase(), {
            institutionId: input.institutionId,
            agentId: input.agentId,
            references: event.references,
          });
      if (citations.length !== event.references.length) {
        throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
          code: "REFERENCE_SCOPE_MISMATCH",
        });
      }
      for (const citation of citations) input.onCitation(citation);
    } else if (event.type === "token") {
      if (citations === null) throw new Error("INVALID_STREAM_ORDER");
      text += event.delta;
      input.onToken(event.delta);
    } else if (event.type === "error") {
      throw Object.assign(new Error(event.code), {
        code: event.code,
        retryable: event.retryable,
      });
    } else if (event.finishReason === "no_evidence") {
      return { text: "", citations: [] };
    }
  }
  if (!citations || !text) {
    throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
  }
  return { text, citations };
}
