import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { GLOBAL_KNOWLEDGE_SPACE_ID } from "@/lib/knowledge/context";
import type { Reference } from "./contracts";

type CitationInput = {
  references: Reference[];
};

type CitationMapping = {
  document_key: string;
  knowledge_space_id: string;
  agent_id: string;
  state: string;
  source_id: string;
  revision_id: string;
  content_checksum: string;
  source: {
    id: string;
    knowledge_space_id: string;
    title: string;
    kind: "url" | "file" | "text" | "web";
    source_url: string | null;
    storage_path: string | null;
    serving_state: string;
  };
  revision: { id: string; knowledge_space_id: string; serving_state: string; title_snapshot: string | null };
};

function replicaIdentity(row: Pick<CitationMapping, "source_id" | "revision_id" | "content_checksum">) {
  return `${row.source_id}:${row.revision_id}:${row.content_checksum}`;
}

function isDirectlyCitable(row: CitationMapping) {
  if (
    row.knowledge_space_id !== GLOBAL_KNOWLEDGE_SPACE_ID ||
    row.agent_id !== GLOBAL_AGENT_ID ||
    row.source.knowledge_space_id !== GLOBAL_KNOWLEDGE_SPACE_ID ||
    row.revision.knowledge_space_id !== GLOBAL_KNOWLEDGE_SPACE_ID ||
    !["serving", "pending_deactivation"].includes(row.source.serving_state)
  ) return false;
  if (row.state === "serving") return row.revision.serving_state === "serving";
  return row.state === "deleting" && ["serving", "not_serving", "deactivated"].includes(row.revision.serving_state);
}

export async function projectCitations(
  supabase: SupabaseClient<Database>,
  input: CitationInput,
) {
  const keys = [...new Set(input.references.map((reference) => reference.documentKey))];
  const { data, error } = await supabase
    .from("lightrag_document_mappings")
    .select(`
      document_key,knowledge_space_id,agent_id,state,source_id,revision_id,content_checksum,
      source:knowledge_sources!inner(id,knowledge_space_id,title,kind,source_url,storage_path,serving_state),
      revision:knowledge_source_revisions!inner(id,knowledge_space_id,serving_state,title_snapshot)
    `)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("agent_id", GLOBAL_AGENT_ID)
    .in("document_key", keys);
  if (error) throw error;
  const byKey = new Map((data ?? []).map((row) => [row.document_key, row as CitationMapping]));
  if (byKey.size !== keys.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }

  const unresolved = [...byKey.values()].filter((row) => !isDirectlyCitable(row));
  if (unresolved.length) {
    // Some earlier adapter builds can retain a processing document ID after a
    // replacement mapping for the identical revision has become serving. It is
    // safe to project only that exact replica; every other non-serving or
    // cross-scoped reference remains a hard failure.
    if (unresolved.some((row) => !["pending", "processing", "deleted"].includes(row.state))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    const { data: servingReplicas, error: replicaError } = await supabase
      .from("lightrag_document_mappings")
      .select("source_id,revision_id,content_checksum")
      .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
      .eq("agent_id", GLOBAL_AGENT_ID)
      .eq("state", "serving");
    if (replicaError) throw replicaError;
    const servingIdentities = new Set(
      (servingReplicas ?? []).map((row) => replicaIdentity(row as Pick<CitationMapping, "source_id" | "revision_id" | "content_checksum">)),
    );
    if (unresolved.some((row) => !servingIdentities.has(replicaIdentity(row)))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
  }

  return input.references.map((reference) => {
    const row = byKey.get(reference.documentKey)!;
    return {
      sourceId: row.source.id,
      title: row.revision.title_snapshot ?? row.source.title,
      location: row.source.kind === "url"
        ? { type: "url", url: row.source.source_url }
        : { type: "file" },
    };
  });
}
