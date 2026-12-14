import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { Injectable } from "@nestjs/common";
import { StorageService } from "../../storage/storage.service";

export type SkillResource = {
  path: string;
  mimeType: string;
  byteSize: number;
  storageKey: string;
  isText: boolean;
  content?: string;
};

export type SkillToolPermission = {
  connectionId: string;
  toolName: string;
  shared: boolean;
};

export type SkillCatalogEntry = {
  skillId: string;
  revisionId: string;
  name: string;
  description: string;
  instructions: string;
  resources: SkillResource[];
  origin: "mcp";
  connectionId: string;
  connectionName: string;
  uri: string;
  digest: string;
  revision: number;
  institutionName: string;
  tools: SkillToolPermission[];
};

/**
 * Public projection returned to the model (and the search endpoint). Resource
 * URIs, revisions, connection identities, and tool names stay server-side.
 * The connection display name is public so same-named services from two
 * connections can be told apart in an offer card.
 */
export type SkillSearchResult = {
  id: string;
  name: string;
  institution: string;
  connectionName: string;
  summary: string;
};

type McpSkillRow = {
  id: string;
  connection_id: string;
  connection_name: string;
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  revision: number;
  resources: Array<{
    uri: string;
    path: string;
    mimeType: string;
    byteSize: number;
    content: string;
  }>;
  institution_name: string | null;
};

type DerivedPermissionRow = {
  name: string;
  is_shared: boolean;
};

type SearchRow = {
  id: string;
  name: string;
  description: string;
  institution_name: string | null;
  connection_name: string;
};

const SEARCH_STOPWORDS = new Set([
  "ada",
  "adalah",
  "atau",
  "bagaimana",
  "bisa",
  "dan",
  "dari",
  "dengan",
  "di",
  "ini",
  "itu",
  "juga",
  "ke",
  "kita",
  "mau",
  "saja",
  "saya",
  "tidak",
  "untuk",
  "yang",
]);

/**
 * Split a citizen query into searchable words. Indonesian filler words are
 * dropped only when other words remain, so a query such as "status" still
 * produces a usable token.
 */
export function searchTokens(query: string): string[] {
  const normalized = query
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!normalized) return [];
  const words = normalized.split(/\s+/).filter((word) => word.length >= 2);
  const meaningful = words.filter((word) => word.length >= 3 && !SEARCH_STOPWORDS.has(word));
  return [...new Set(meaningful.length > 0 ? meaningful : words)].slice(0, 12);
}

function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * Rank a candidate by whole-phrase matches first and individual words second.
 * Name matches win over description matches so a citizen typing "KTP hilang"
 * reaches KTP Elektronik, while "cek KTP sudah jadi belum" reaches the status
 * skill because that description carries more of the intent words.
 */
export function relevanceScore(input: {
  query: string;
  tokens: string[];
  name: string;
  description: string;
  institution?: string;
  connectionName?: string;
}): number {
  const phrase = input.query.toLowerCase().trim();
  const name = input.name.toLowerCase();
  const description = input.description.toLowerCase();
  const institution = (input.institution ?? "").toLowerCase();
  const connectionName = (input.connectionName ?? "").toLowerCase();
  let score = 0;
  if (phrase && name.includes(phrase)) score += 12;
  if (phrase && description.includes(phrase)) score += 6;
  if (phrase && connectionName.includes(phrase)) score += 6;
  if (phrase && institution.includes(phrase)) score += 6;
  for (const token of input.tokens) {
    if (name.includes(token)) score += 3;
    if (description.includes(token)) score += 1;
    if (connectionName.includes(token)) score += 2;
    if (institution.includes(token)) score += 2;
  }
  return score;
}

/**
 * True when the citizen's message mentions the service name as a whole word,
 * e.g. "melalui Fixture A" names "Fixture A" but not "Fixtures".
 */
export function messageNamesService(message: string | undefined, serviceName: string): boolean {
  const text = message?.trim().toLowerCase() ?? "";
  const name = serviceName.trim().toLowerCase();
  if (!text || !name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
}

/** Put explicitly named services first and never drop them, even when the
 * caller asked for a smaller page. */
export function mergeNamedServices(
  results: SkillSearchResult[],
  named: SkillSearchResult[],
  limit: number,
): SkillSearchResult[] {
  if (named.length === 0) return results;
  const seen = new Set<string>();
  return [...named, ...results]
    .filter((result) => {
      if (seen.has(result.id)) return false;
      seen.add(result.id);
      return true;
    })
    .slice(0, Math.max(limit, named.length));
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

function stripNegatedTerms(message: string): string {
  return message.replace(/\b(?:bukan|jangan|tidak)\s+[a-z0-9-]+\b/gi, " ");
}

function serviceMatchesTerm(service: SkillSearchResult, term: string): boolean {
  const normalized = normalizeText(term).trim();
  if (!normalized) return false;
  const fields = [service.name, service.institution, service.summary, service.connectionName].map(
    normalizeText,
  );
  return fields.some((field) => messageNamesService(field, normalized));
}

function extractExplicitQualifiers(message: string): string[] {
  const cleaned = stripNegatedTerms(message);
  const qualifiers: string[] = [];
  const pattern = /\b(?:di|pada|koneksi|instansi)\s+([A-Za-z0-9][A-Za-z0-9-]{2,})\b/gi;
  for (const match of cleaned.matchAll(pattern)) {
    const token = match[1];
    const lower = token.toLowerCase();
    if (
      ["sini", "sana", "aplikasi", "web", "situs", "layanan", "loket", "halaman"].includes(lower)
    ) {
      continue;
    }
    if (!qualifiers.some((existing) => existing.toLowerCase() === lower)) qualifiers.push(token);
  }
  return qualifiers;
}

export type RequestedServiceResolution =
  | { kind: "selected"; service: SkillSearchResult }
  | { kind: "ambiguous"; services: SkillSearchResult[] }
  | { kind: "unavailable"; qualifiers: string[] };

/**
 * Resolve which of several same-named public services the citizen means.
 * Connection display label and institution are the public disambiguators; the
 * revision number is never used because a newer revision says nothing about
 * which institution or connection the citizen asked for.
 */
export function resolveRequestedService(
  services: SkillSearchResult[],
  message: string,
): RequestedServiceResolution {
  if (services.length === 0) return { kind: "unavailable", qualifiers: [] };
  const cleaned = stripNegatedTerms(message);
  const qualifiers = extractExplicitQualifiers(message);
  let pool = services;
  if (qualifiers.length > 0) {
    pool = services.filter((service) =>
      qualifiers.every((qualifier) => serviceMatchesTerm(service, qualifier)),
    );
    if (pool.length === 0) return { kind: "unavailable", qualifiers };
  }
  if (pool.length === 1) return { kind: "selected", service: pool[0] };
  const connectionMatches = pool.filter((service) => {
    const name = service.connectionName;
    if (!name) return false;
    const segments = name
      .split(/[^A-Za-z0-9]+/)
      .filter((segment) => segment.length >= 4 && !/^\d+$/.test(segment));
    return (
      messageNamesService(cleaned, name) ||
      segments.some((segment) => messageNamesService(cleaned, segment))
    );
  });
  if (connectionMatches.length === 1) {
    return { kind: "selected", service: connectionMatches[0] };
  }
  if (connectionMatches.length > 1) pool = connectionMatches;
  const institutionMatches = pool.filter((service) =>
    messageNamesService(cleaned, service.institution),
  );
  if (institutionMatches.length === 1) {
    return { kind: "selected", service: institutionMatches[0] };
  }
  if (institutionMatches.length > 1) pool = institutionMatches;
  if (pool.length === 1) return { kind: "selected", service: pool[0] };
  // Legacy installations can expose the exact same service descriptor from two
  // connections of one institution (for example Antrean and Dukcapil). They
  // are interchangeable public duplicates, so pick a stable canonical one
  // instead of forcing the citizen to choose between identical labels.
  const signatures = new Set(
    pool.map((service) =>
      [service.name, service.institution, service.summary].map(normalizeText).join("\u0000"),
    ),
  );
  if (signatures.size === 1) {
    const canonical = [...pool].sort(
      (left, right) =>
        left.connectionName.localeCompare(right.connectionName, "id") ||
        left.id.localeCompare(right.id),
    )[0];
    return { kind: "selected", service: canonical };
  }
  return { kind: "ambiguous", services: pool };
}

export function clarificationMessage(serviceName: string, services: SkillSearchResult[]): string {
  const labels = services
    .map((service) =>
      service.connectionName
        ? `${service.name} pada koneksi ${service.connectionName} (${service.institution})`
        : `${service.name} (${service.institution})`,
    )
    .join("; ");
  return `Ada beberapa layanan ${serviceName} yang tersedia: ${labels}. Sebutkan nama koneksi atau instansi yang Anda maksud agar saya dapat menawarkan layanan yang tepat.`;
}

@Injectable()
export class SkillRuntimeLoader {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  /**
   * Search only public MCP skill metadata. The full instructions, resource
   * URIs, connection identity, and tool grants are never selected here.
   *
   * The SQL filter admits any word match without applying the requested limit,
   * then this method ranks candidates by whole phrase and word relevance. A
   * limit applied before ranking would hide the status skill behind an
   * application skill whose name also contains "KTP".
   */
  async search(input: {
    agentId: string;
    institutionId: string | null;
    query: string;
    limit?: number;
  }): Promise<SkillSearchResult[]> {
    const phrase = input.query.trim().slice(0, 120);
    const tokens = searchTokens(phrase);
    const patterns = tokens.length > 0 ? tokens.map(likePattern) : [likePattern(phrase)];
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 25);
    const rows = await this.dataSource.query<SearchRow[]>(
      `select distinct on (s.id) s.id, sr.name, sr.description,
              coalesce(i.name, c.name) as institution_name,
              c.name as connection_name
         from public.mcp_skill_revisions sr
         join public.mcp_skills s on s.id = sr.skill_id
         join public.mcp_runtime_connections c on c.id = s.connection_id
         join public.institutions i on i.id = c.institution_id
        where s.is_active
          and not s.admin_disabled
          and sr.revision = c.published_revision
          and ($1::uuid is null or c.institution_id = $1)
          and (
            $2::text = '%%'
            or exists (
              select 1
                from unnest($3::text[]) as term(pattern)
               where sr.name ilike term.pattern
                  or sr.description ilike term.pattern
                  or c.name ilike term.pattern
                  or i.name ilike term.pattern
            )
          )
        order by s.id, sr.name
        limit 200`,
      [input.institutionId, `%${phrase.replace(/[\\%_]/g, "\\$&")}%`, patterns],
    );
    return rows
      .map((row) => ({
        row,
        score: relevanceScore({
          query: phrase,
          tokens,
          name: row.name,
          description: row.description,
          institution: row.institution_name ?? undefined,
          connectionName: row.connection_name,
        }),
      }))
      .filter((candidate) => candidate.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.row.name.localeCompare(right.row.name, "id") ||
          left.row.id.localeCompare(right.row.id),
      )
      .slice(0, limit)
      .map(({ row }) => ({
        id: row.id,
        name: row.name,
        institution: row.institution_name ?? "Platform",
        connectionName: row.connection_name,
        summary: row.description,
      }));
  }

  /**
   * Load exactly one active MCP skill revision. This is the only method the
   * conversation runtime uses to obtain instructions, resources, or tool
   * grants. Local skill packages are intentionally not readable here.
   */
  async loadEntry(input: {
    agentId: string;
    institutionId: string | null;
    skillId: string;
    expectedConnectionId?: string | null;
    expectedRevisionId?: string | null;
    expectedRevision?: number | null;
    expectedDigest?: string | null;
  }): Promise<SkillCatalogEntry | null> {
    const remote = await this.dataSource.query<McpSkillRow[]>(
      `select s.id, s.connection_id, c.name as connection_name, sr.uri, sr.name, sr.description,
              sr.instructions, sr.digest, sr.revision, sr.resources,
              coalesce(i.name, c.name) as institution_name
         from public.mcp_skills s
         join public.mcp_skill_revisions sr on sr.skill_id = s.id
         join public.mcp_runtime_connections c on c.id = s.connection_id
         join public.institutions i on i.id = c.institution_id
        where s.id = $1
          and s.is_active
          and not s.admin_disabled
          and sr.revision = c.published_revision
          and ($2::uuid is null or c.institution_id = $2)
          and ($5::uuid is null or c.id = $5)
          and ($3::integer is null or sr.revision = $3)
          and ($4::text is null or $4::text = '' or sr.digest = $4)
        limit 1`,
      [
        input.skillId,
        input.institutionId,
        input.expectedRevision ?? null,
        input.expectedDigest ?? null,
        input.expectedConnectionId ?? null,
      ],
    );
    if (remote[0]) return this.remoteEntry(remote[0]);
    return null;
  }

  /**
   * Catalogue view retained for compatibility with callers that need every
   * available entry. The conversation runtime does not use it; it loads only
   * the active revision through `loadEntry`.
   */
  async loadCatalog(input: {
    agentId: string;
    institutionId: string | null;
  }): Promise<SkillCatalogEntry[]> {
    const remote = await this.dataSource.query<McpSkillRow[]>(
      `select s.id, s.connection_id, c.name as connection_name, sr.uri, sr.name, sr.description,
              sr.instructions, sr.digest, sr.revision, sr.resources,
              coalesce(i.name, c.name) as institution_name
         from public.mcp_skills s
         join public.mcp_skill_revisions sr on sr.skill_id = s.id
         join public.mcp_runtime_connections c on c.id = s.connection_id
         join public.institutions i on i.id = c.institution_id
        where s.is_active
          and not s.admin_disabled
          and sr.revision = c.published_revision
          and ($1::uuid is null or c.institution_id = $1)
        order by sr.name, sr.uri`,
      [input.institutionId],
    );
    return Promise.all(remote.map((row) => this.remoteEntry(row)));
  }

  private async remoteEntry(row: McpSkillRow): Promise<SkillCatalogEntry> {
    // Derive grants from the published revision of this exact connection. The
    // stored permission table follows the newest draft revision, so using it
    // here would let an unpublished discovery widen a published service.
    const derived = await this.dataSource
      .query<DerivedPermissionRow[]>(
        `select t.name,
                (coalesce(t.capability_metadata->>'gov.gemastik/skillUri', '') = ''
                 and jsonb_typeof(t.capability_metadata->'gov.gemastik/skillUri') is distinct from 'array') as is_shared
           from public.mcp_tools t
           join public.mcp_connections c on c.id = t.connection_id
          where t.connection_id = $1
            and t.is_active
            and not t.admin_disabled
            and t.discovery_revision = c.published_revision
            and (
              coalesce(t.capability_metadata->>'gov.gemastik/skillUri', '') = ''
              or t.capability_metadata->>'gov.gemastik/skillUri' = $2
              or (
                jsonb_typeof(t.capability_metadata->'gov.gemastik/skillUri') = 'array'
                and t.capability_metadata->'gov.gemastik/skillUri' ? $2
              )
            )
          order by t.name`,
        [row.connection_id, row.uri],
      )
      .catch(() => [] as DerivedPermissionRow[]);
    const permissions: SkillToolPermission[] = derived.map((permission) => ({
      connectionId: row.connection_id,
      toolName: permission.name,
      shared: permission.is_shared,
    }));
    return {
      skillId: row.id,
      // Remote revisions keep the stable catalogue row id so an offer can be
      // validated against the integer revision and digest recorded with it.
      revisionId: row.id,
      name: row.name,
      description: row.description,
      instructions: row.instructions,
      resources: Array.isArray(row.resources)
        ? row.resources.map((resource) => ({
            path: resource.path,
            mimeType: resource.mimeType,
            byteSize: resource.byteSize,
            storageKey: "",
            isText: resource.mimeType.startsWith("text/"),
            content: resource.content,
          }))
        : [],
      origin: "mcp" as const,
      connectionId: row.connection_id,
      connectionName: row.connection_name,
      uri: row.uri,
      digest: row.digest,
      revision: row.revision,
      institutionName: row.institution_name ?? "Instansi",
      tools: permissions,
    };
  }

  async readResource(input: {
    entry: SkillCatalogEntry;
    path: string;
    offset: number;
    limit: number;
  }): Promise<
    | { kind: "text"; path: string; mimeType: string; content: string; nextOffset: number | null }
    | { kind: "image"; path: string; mimeType: string; dataUrl: string }
  > {
    const resource = input.entry.resources.find((candidate) => candidate.path === input.path);
    if (!resource) throw new Error("SKILL_RESOURCE_NOT_FOUND");
    const bytes =
      typeof resource.content === "string"
        ? Buffer.from(resource.content, "utf8")
        : await this.storage.getObjectBytes(this.storage.buckets.skills, resource.storageKey);
    if (!resource.isText) {
      if (bytes.byteLength > 5 * 1024 * 1024) throw new Error("SKILL_RESOURCE_TOO_LARGE");
      return {
        kind: "image",
        path: resource.path,
        mimeType: resource.mimeType,
        dataUrl: `data:${resource.mimeType};base64,${bytes.toString("base64")}`,
      };
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const offset = Math.min(input.offset, text.length);
    const limit = Math.min(Math.max(input.limit, 1), 32_768);
    const end = Math.min(offset + limit, text.length);
    return {
      kind: "text",
      path: resource.path,
      mimeType: resource.mimeType,
      content: text.slice(offset, end),
      nextOffset: end < text.length ? end : null,
    };
  }
}
