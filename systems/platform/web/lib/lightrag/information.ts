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

type InformationInput = {
  query: string;
  institutionId: string;
  agentId: string;
  responseInstructions?: string;
  signal: AbortSignal;
  onCitation(citation: Citation): void;
  onToken(delta: string): void;
  client?: LightRagClient;
  projectCitations?: typeof defaultProjectCitations;
};

function informationClient(input: InformationInput) {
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
    // The AI plane allows the local query model up to 90 seconds. Keep the
    // caller budget above that boundary so retrieval is not cancelled while
    // LightRAG is still producing a valid, cited answer.
    timeoutMs: 120_000,
  });
  const citationGate = input.projectCitations ?? defaultProjectCitations;
  return { workspaceKey, client, citationGate };
}

async function projectReferences(input: InformationInput, references: Parameters<typeof defaultProjectCitations>[1]["references"]) {
  const { citationGate } = informationClient(input);
  const citations = references.length === 0
    ? []
    : await citationGate(createAdminSupabase(), {
        institutionId: input.institutionId,
        agentId: input.agentId,
        references,
      });
  if (citations.length !== references.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }
  return citations;
}

export async function retrieveInformation(input: InformationInput) {
  const { workspaceKey, client } = informationClient(input);
  for await (const event of client.queryStream(
    workspaceKey,
    input.query,
    input.signal,
    input.responseInstructions,
  )) {
    if (event.type === "references") {
      // Returning here closes the stream. Retrieval consumers do not need to
      // wait for LightRAG's answer generation after evidence is available.
      return projectReferences(input, event.references);
    }
    if (event.type === "error") {
      throw Object.assign(new Error(event.code), {
        code: event.code,
        retryable: event.retryable,
      });
    }
    if (event.type === "done" && event.finishReason === "no_evidence") return [];
  }
  throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
}

export async function answerInformation(input: InformationInput) {
  const { workspaceKey, client } = informationClient(input);
  let citations: Citation[] | null = null;
  let text = "";
  for await (const event of client.queryStream(
    workspaceKey,
    input.query,
    input.signal,
    input.responseInstructions,
  )) {
    if (event.type === "references") {
      citations = await projectReferences(input, event.references);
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
