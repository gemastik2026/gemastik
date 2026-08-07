import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { Citation } from "@/lib/gov-agent/contracts";
import type { Reference } from "./contracts";

type CitationInput = {
  references: Reference[];
  query?: string;
};

type CitationMapping = {
  document_key: string;
  knowledge_space_id: string;
  agent_id: string;
  state: string;
  source_id: string;
  revision_id: string;
  content_checksum: string;
  knowledge_space: {
    owner_scope: string;
    institution_id: string | null;
    institutions: { status: string } | null;
  };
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

type ScrapeCitationMetadata = {
  knowledge_space_id: string;
  knowledge_source_id: string;
  promoted_revision_id: string | null;
  state: string;
  links: unknown;
  images: unknown;
};

const spaceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function replicaIdentity(row: Pick<CitationMapping, "source_id" | "revision_id" | "content_checksum">) {
  return `${row.source_id}:${row.revision_id}:${row.content_checksum}`;
}

/** Requires the mapping, source, and revision to share one real Knowledge Space
 * id (UUID) and the singleton global Agent. The legacy text "global" singleton
 * is never citable. */
function sameSpaceIdentity(row: CitationMapping) {
  return row.agent_id === GLOBAL_AGENT_ID
    && spaceIdPattern.test(row.knowledge_space_id)
    && row.source.knowledge_space_id === row.knowledge_space_id
    && row.revision.knowledge_space_id === row.knowledge_space_id;
}

function isDirectlyCitable(row: CitationMapping) {
  if (
    !sameSpaceIdentity(row) ||
    !["serving", "pending_deactivation"].includes(row.source.serving_state)
  ) return false;
  if (row.state === "serving") return row.revision.serving_state === "serving";
  return row.state === "deleting" && ["serving", "not_serving", "deactivated"].includes(row.revision.serving_state);
}

/** Eligibility is Platform owner or institution owner with institutions.status=active. */
function isEligibleOwner(row: CitationMapping) {
  const space = row.knowledge_space;
  if (!space) return false;
  if (space.owner_scope === "platform") return space.institution_id === null;
  return space.institution_id !== null
    && space.institutions?.status === "active";
}

const MAX_RELATED_CITATION_URLS = 50;
const MAX_FALLBACK_CITATIONS = 3;
const IMAGE_HOSTS_TO_EXCLUDE = new Set(["fonts.gstatic.com"]);
const RELEVANCE_STOP_WORDS = new Set([
  "ada",
  "adalah",
  "apa",
  "apakah",
  "atau",
  "bagaimana",
  "cara",
  "dalam",
  "dan",
  "dari",
  "dengan",
  "di",
  "ini",
  "itu",
  "jelaskan",
  "ke",
  "mengenai",
  "oleh",
  "pada",
  "ppid",
  "saya",
  "seputar",
  "tentang",
  "untuk",
  "yang",
]);

function verifiedHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return value;
  } catch {
    return null;
  }
}

function verifiedUrlList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const urls: string[] = [];
  for (const candidate of value) {
    const url = verifiedHttpUrl(candidate);
    if (!url || urls.includes(url)) continue;
    urls.push(url);
    if (urls.length >= MAX_RELATED_CITATION_URLS) break;
  }
  return urls;
}

function verifiedImageUrl(value: unknown): string | null {
  const url = verifiedHttpUrl(value);
  if (!url) return null;
  try {
    return IMAGE_HOSTS_TO_EXCLUDE.has(new URL(url).hostname.toLowerCase())
      ? null
      : url;
  } catch {
    return null;
  }
}

function verifiedImageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const urls: string[] = [];
  for (const candidate of value) {
    const url = verifiedImageUrl(candidate);
    if (!url || urls.includes(url)) continue;
    urls.push(url);
    if (urls.length >= MAX_RELATED_CITATION_URLS) break;
  }
  return urls;
}

function relevanceTerms(value: string | undefined): Set<string> {
  if (!value) return new Set();
  return new Set(
    value
      .toLocaleLowerCase("id-ID")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/g)
      .filter((term) => (term.length >= 3 || /^\d+$/.test(term)) && !RELEVANCE_STOP_WORDS.has(term)),
  );
}

function citationRelevance(row: CitationMapping, query: string | undefined) {
  const queryTerms = relevanceTerms(query);
  if (queryTerms.size === 0) return 0;
  const sourceTerms = relevanceTerms([
    row.source.title,
    row.revision.title_snapshot,
    row.source.source_url,
  ].filter(Boolean).join(" "));
  return [...queryTerms].filter((term) => sourceTerms.has(term)).length;
}

function citationMappingKey(sourceId: string, revisionId: string) {
  return `${sourceId}:${revisionId}`;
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
      knowledge_space:knowledge_spaces!inner(owner_scope,institution_id,institutions(status)),
      source:knowledge_sources!inner(id,knowledge_space_id,title,kind,source_url,storage_path,serving_state),
      revision:knowledge_source_revisions!inner(id,knowledge_space_id,serving_state,title_snapshot)
    `)
    .eq("agent_id", GLOBAL_AGENT_ID)
    .in("document_key", keys);
  if (error) throw error;
  const byKey = new Map((data ?? []).map((row) => [row.document_key, row as CitationMapping]));
  if (byKey.size !== keys.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }

  const unresolved = [...byKey.values()].filter(
    (row) => !isDirectlyCitable(row) || !isEligibleOwner(row),
  );
  if (unresolved.length) {
    // Inactive-institution and cross-scoped owners leave the runtime entirely.
    if (unresolved.some((row) => !isEligibleOwner(row))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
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

  const webRows = [...byKey.values()].filter(
    (row) => row.source.kind === "url" || row.source.kind === "web",
  );
  const scrapeByMapping = new Map<string, ScrapeCitationMetadata>();
  if (webRows.length > 0) {
    const sourceIds = [...new Set(webRows.map((row) => row.source.id))];
    const revisionIds = [...new Set(webRows.map((row) => row.revision.id))];
    const { data: scrapeRows, error: scrapeError } = await supabase
      .from("web_scrape_item_revisions")
      .select("knowledge_space_id,knowledge_source_id,promoted_revision_id,state,links,images")
      .eq("knowledge_space_id", webRows[0]!.knowledge_space_id)
      .in("knowledge_source_id", sourceIds)
      .in("promoted_revision_id", revisionIds);
    if (!scrapeError) {
      for (const row of (scrapeRows ?? []) as unknown as ScrapeCitationMetadata[]) {
        if (row.state !== "indexed" || !row.promoted_revision_id) continue;
        if (row.knowledge_space_id !== webRows[0]!.knowledge_space_id) continue;
        scrapeByMapping.set(
          citationMappingKey(row.knowledge_source_id, row.promoted_revision_id),
          row,
        );
      }
    }
  }

  const projected = input.references.map((reference) => {
    const row = byKey.get(reference.documentKey)!;
    const pageUrl = (row.source.kind === "url" || row.source.kind === "web")
      ? verifiedHttpUrl(row.source.source_url)
      : null;
    const scrapeMetadata = scrapeByMapping.get(
      citationMappingKey(row.source.id, row.revision.id),
    );
    const links = verifiedUrlList(scrapeMetadata?.links);
    const images = verifiedImageList(scrapeMetadata?.images);
    const citation: Citation = {
      sourceId: row.source.id,
      title: row.revision.title_snapshot ?? row.source.title,
      location: pageUrl
        ? { type: "url", url: pageUrl }
        : { type: "file" },
      ...(links.length > 0 ? { links } : {}),
      ...(images.length > 0 ? { images } : {}),
    };
    return { citation, relevance: citationRelevance(row, input.query) };
  });

  const maximumRelevance = Math.max(...projected.map((item) => item.relevance), 0);
  const relevant = projected.filter(
    (item) => maximumRelevance > 0 && item.relevance === maximumRelevance,
  );
  const selected = relevant.length > 0
    ? relevant
    : projected.slice(0, MAX_FALLBACK_CITATIONS);
  return selected.map((item) => item.citation);
}
