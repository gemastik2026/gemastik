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
  uri: string;
  digest: string;
  revision: number;
  institutionName: string;
  tools: SkillToolPermission[];
};

/**
 * Public projection returned to the model (and the search endpoint). Resource
 * URIs, revisions, connection identities, and tool names stay server-side.
 */
export type SkillSearchResult = {
  id: string;
  name: string;
  institution: string;
  summary: string;
};

type McpSkillRow = {
  id: string;
  connection_id: string;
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

type PermissionRow = {
  connection_id: string;
  tool_name: string;
  is_shared: boolean;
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
}): number {
  const phrase = input.query.toLowerCase().trim();
  const name = input.name.toLowerCase();
  const description = input.description.toLowerCase();
  let score = 0;
  if (phrase && name.includes(phrase)) score += 12;
  if (phrase && description.includes(phrase)) score += 6;
  for (const token of input.tokens) {
    if (name.includes(token)) score += 3;
    if (description.includes(token)) score += 1;
  }
  return score;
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
      `select distinct on (s.id) s.id, s.name, s.description,
              coalesce(i.name, c.name) as institution_name
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         left join public.institutions i on i.id = c.institution_id
        where s.is_active
          and s.revision = c.discovery_revision
          and (
            c.owner_scope = 'platform'
            or ($1::uuid is null and (i.status is null or i.status = 'active'))
            or c.institution_id = $1
          )
          and (
            $2::text = '%%'
            or exists (
              select 1
                from unnest($3::text[]) as term(pattern)
               where s.name ilike term.pattern
                  or s.description ilike term.pattern
            )
          )
        order by s.id, s.name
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
    expectedRevisionId?: string | null;
    expectedRevision?: number | null;
    expectedDigest?: string | null;
  }): Promise<SkillCatalogEntry | null> {
    const remote = await this.dataSource.query<McpSkillRow[]>(
      `select s.id, s.connection_id, s.uri, s.name, s.description, s.instructions,
              s.digest, s.revision, s.resources,
              coalesce(i.name, c.name) as institution_name
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         left join public.institutions i on i.id = c.institution_id
        where s.id = $1
          and s.is_active
          and s.revision = c.discovery_revision
          and (
            c.owner_scope = 'platform'
            or ($2::uuid is null and (i.status is null or i.status = 'active'))
            or c.institution_id = $2
          )
          and ($3::integer is null or s.revision = $3)
          and ($4::text is null or $4::text = '' or s.digest = $4)
        limit 1`,
      [
        input.skillId,
        input.institutionId,
        input.expectedRevision ?? null,
        input.expectedDigest ?? null,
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
      `select s.id, s.connection_id, s.uri, s.name, s.description, s.instructions,
              s.digest, s.revision, s.resources,
              coalesce(i.name, c.name) as institution_name
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         left join public.institutions i on i.id = c.institution_id
        where s.is_active
          and s.revision = c.discovery_revision
          and (
            c.owner_scope = 'platform'
            or ($1::uuid is null and (i.status is null or i.status = 'active'))
            or c.institution_id = $1
          )
        order by s.name, s.uri`,
      [input.institutionId],
    );
    return Promise.all(remote.map((row) => this.remoteEntry(row)));
  }

  private async remoteEntry(row: McpSkillRow): Promise<SkillCatalogEntry> {
    const stored = await this.dataSource
      .query<PermissionRow[]>(
        `select connection_id, tool_name, is_shared
           from public.skill_tool_permissions
          where skill_id = $1 and revision_id = $1
          order by tool_name`,
        [row.id],
      )
      .catch(() => [] as PermissionRow[]);
    let permissions: SkillToolPermission[] = stored.map((permission) => ({
      connectionId: permission.connection_id,
      toolName: permission.tool_name,
      shared: permission.is_shared,
    }));
    if (permissions.length === 0) {
      const derived = await this.dataSource
        .query<DerivedPermissionRow[]>(
          `select t.name,
                  (coalesce(t.capability_metadata->>'gov.gemastik/skillUri', '') = ''
                   and jsonb_typeof(t.capability_metadata->'gov.gemastik/skillUri') is distinct from 'array') as is_shared
             from public.mcp_tools t
             join public.mcp_connections c on c.id = t.connection_id
            where t.connection_id = $1
              and t.is_active
              and t.discovery_revision = c.discovery_revision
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
      permissions = derived.map((permission) => ({
        connectionId: row.connection_id,
        toolName: permission.name,
        shared: permission.is_shared,
      }));
    }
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
