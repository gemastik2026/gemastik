import { z } from "zod";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import {
  effectivePage,
  isNumberedPageQuery,
  numberedPage,
  numberedPageOffset,
  parsePageWindow,
} from "../common/pagination";
import { resolveActiveInstitution } from "../common/resource-owner";
import {
  callTool,
  checkConnection,
  discoverConnection,
  type McpConnectionSecret,
} from "./mcp.gateway";
import { credentialKeyFromBase64, encryptCredential } from "./mcp.crypto";
import { validateMcpEndpoint, mcpEndpointOptions, McpEndpointError } from "./mcp.endpoint";
import {
  operationClassSchema,
  readStringMetadata,
  validateToolContract,
  validateToolReferences,
} from "../conversations/agent/service-contract";
import { isArray, isRecord, recordOf } from "../common/value";

function errorString(error: unknown, key: string): string | undefined {
  if (!isRecord(error)) return undefined;
  const value = error[key];
  return typeof value === "string" ? value : undefined;
}

type ConnectionRow = {
  id: string;
  name: string;
  endpoint: string;
  reference_adapter: boolean;
  auth_type: "none" | "bearer_token";
  encrypted_credential: Buffer | null;
  credential_iv: Buffer | null;
  credential_tag: Buffer | null;
  status: "unknown" | "healthy" | "unhealthy";
  health_metadata: Record<string, unknown>;
  discovery_revision: number;
  last_checked_at: Date | null;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  created_at: Date;
  updated_at: Date;
};

type McpConnectionListRow = {
  id: string;
  name: string;
  endpoint: string;
  reference_adapter: boolean;
  auth_type: "none" | "bearer_token";
  status: string | null;
  discovery_revision: number;
  published_revision: number | null;
  published_at: Date | null;
  last_checked_at: Date | null;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  created_at: Date;
  updated_at: Date;
};

type McpToolDetailRow = {
  id: string;
  name: string;
  qualifiedName: string;
  description: string | null;
  inputSchema: unknown;
  capabilityMetadata: unknown;
  discoveryRevision: number;
  active: boolean;
  adminDisabled?: boolean | undefined;
  operationClass?: string | undefined;
};

type McpToolListRow = {
  id: string;
  name: string;
  qualified_name: string;
  description: string | null;
  input_schema: unknown;
  discovery_revision: number;
  is_active: boolean;
  connection_id: string;
  connection_name: string;
  connection_status: string | null;
};

export type McpCollectionQuery = {
  search?: string | undefined;
  owner?: string | undefined;
  health?: string | undefined;
  cursorValue?: string | undefined;
  cursorId?: string | undefined;
  cursorDirection?: string | undefined;
  limit?: string | undefined;
  mode?: string | undefined;
  page?: string | undefined;
  pageSize?: string | undefined;
};

export type McpCatalogQuery = {
  search?: string | undefined;
  owner?: string | undefined;
  status?: string | undefined;
  mode?: string | undefined;
  page?: string | undefined;
  pageSize?: string | undefined;
};

type McpSkillCatalogRow = {
  id: string;
  connection_id: string;
  connection_name: string;
  connection_owner_scope: "platform" | "institution";
  connection_institution_id: string | null;
  institution_slug: string | null;
  institution_name: string | null;
  institution_status: "active" | "inactive" | null;
  connection_status: string | null;
  discovery_revision: number;
  published_revision: number | null;
  uri: string;
  name: string;
  description: string;
  digest: string;
  revision: number;
  is_active: boolean;
  resource_count: number;
  updated_at: Date;
};

type McpSkillCatalogDetailRow = McpSkillCatalogRow & {
  instructions: string;
  resources: unknown;
};

function catalogResourceList(value: unknown) {
  if (!isArray(value)) return [];
  return value.flatMap((resource) => {
    if (!resource || typeof resource !== "object" || isArray(resource)) return [];
    const item = recordOf(resource);
    const path = typeof item["path"] === "string" ? item["path"] : null;
    const uri = typeof item["uri"] === "string" ? item["uri"] : null;
    if (!path && !uri) return [];
    return [
      {
        path: path ?? uri ?? "",
        uri: uri ?? "",
        mimeType:
          typeof item["mimeType"] === "string" ? item["mimeType"] : "application/octet-stream",
        byteSize:
          typeof item["byteSize"] === "number" && Number.isFinite(item["byteSize"])
            ? Math.max(0, Math.trunc(item["byteSize"]))
            : 0,
        content: typeof item["content"] === "string" ? item["content"] : null,
      },
    ];
  });
}

function catalogItem(row: McpSkillCatalogRow) {
  return {
    id: row.id,
    connectionId: row.connection_id,
    connectionName: row.connection_name,
    uri: row.uri,
    name: row.name,
    description: row.description,
    digest: row.digest,
    revision: row.revision,
    isActive: row.is_active,
    resourceCount: row.resource_count,
    updatedAt: row.updated_at,
    connection: {
      id: row.connection_id,
      name: row.connection_name,
      status: row.connection_status,
      discoveryRevision: row.discovery_revision,
      publishedRevision: row.published_revision,
      isPublished: row.published_revision !== null,
    },
    owner: {
      ownerScope: row.connection_owner_scope,
      institutionId: row.connection_institution_id,
      institutionSlug: row.institution_slug,
      institutionName: row.institution_name,
      institutionStatus: row.institution_status,
    },
  };
}

const catalogQuery = z.object({
  search: z.string().trim().max(120).optional(),
  owner: z.union([z.literal("platform"), z.literal("all"), z.uuid()]).optional(),
  status: z.enum(["active", "all"]).default("active"),
  mode: z.string().optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

const catalogSelect = `
  select s.id, s.connection_id, c.name as connection_name,
         c.owner_scope::text as connection_owner_scope,
         c.institution_id as connection_institution_id,
         i.slug::text as institution_slug, i.name as institution_name,
         i.status::text as institution_status, c.status::text as connection_status,
         c.discovery_revision, c.published_revision,
         sr.uri, sr.name, sr.description, sr.digest, sr.revision,
         s.is_active, jsonb_array_length(sr.resources) as resource_count,
         s.updated_at
    from public.mcp_skills s
    join public.mcp_connections c on c.id = s.connection_id
    join public.mcp_skill_revisions sr
      on sr.skill_id = s.id and sr.revision = c.discovery_revision
    left join public.institutions i on i.id = c.institution_id`;

type ManagedConnectionRow = Omit<
  ConnectionRow,
  "encrypted_credential" | "credential_iv" | "credential_tag"
> & {
  credential_stored: boolean;
  institution_slug: string | null;
  institution_name: string | null;
  institution_status: "active" | "inactive" | null;
  protocol_revision: string | null;
  server_capabilities: Record<string, unknown>;
  skills_revision: number;
  published_revision: number | null;
  published_at: Date | null;
  published_by: string | null;
  tool_count: number;
  active_tool_count: number;
  skill_count: number;
  active_skill_count: number;
};

const managedConnections = `
  select c.id, c.name, c.endpoint, c.reference_adapter, c.auth_type, c.status,
         c.discovery_revision, c.last_checked_at, c.owner_scope, c.institution_id,
         c.created_at, c.updated_at, c.health_metadata,
         c.protocol_revision, c.server_capabilities, c.skills_revision,
         c.published_revision, c.published_at, c.published_by,
         c.encrypted_credential is not null as credential_stored,
         i.slug::text as institution_slug, i.name as institution_name,
         i.status as institution_status,
         (select count(*)::int from public.mcp_tools t
           where t.connection_id = c.id and t.discovery_revision = c.discovery_revision) as tool_count,
         (select count(*)::int from public.mcp_tools t
           where t.connection_id = c.id and t.discovery_revision = c.discovery_revision
             and t.is_active and not t.admin_disabled) as active_tool_count,
         (select count(*)::int from public.mcp_skills s
           where s.connection_id = c.id and s.revision = c.discovery_revision) as skill_count,
         (select count(*)::int from public.mcp_skills s
           where s.connection_id = c.id and s.revision = c.discovery_revision
             and s.is_active and not s.admin_disabled) as active_skill_count
    from public.mcp_connections c
    left join public.institutions i on i.id = c.institution_id`;

function connectionItem(row: ManagedConnectionRow) {
  const isPublished = row.published_revision !== null;
  return {
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    authType: row.auth_type,
    status: row.status,
    discoveryRevision: row.discovery_revision,
    protocolRevision: row.protocol_revision,
    serverCapabilities: row.server_capabilities,
    skillsRevision: row.skills_revision,
    lastCheckedAt: row.last_checked_at,
    publication: {
      isPublished,
      publishedRevision: row.published_revision,
      publishedAt: row.published_at,
      publishedBy: row.published_by,
      pendingRevision:
        row.discovery_revision > 0 &&
        (row.published_revision === null || row.published_revision !== row.discovery_revision),
    },
    counts: {
      tools: row.tool_count,
      activeTools: row.active_tool_count,
      skills: row.skill_count,
      activeSkills: row.active_skill_count,
    },
    owner: {
      ownerScope: row.owner_scope,
      institutionId: row.institution_id,
      institutionSlug: row.institution_slug,
      institutionName: row.institution_name,
      institutionStatus: row.institution_status,
    },
  };
}

const collectionQuery = z.object({
  search: z.string().trim().max(120).optional(),
  owner: z.union([z.literal("platform"), z.literal("all"), z.uuid()]).optional(),
  health: z.enum(["unknown", "healthy", "unhealthy"]).optional(),
  cursorValue: z.string().min(1).max(300).optional(),
  cursorId: z.uuid().optional(),
  cursorDirection: z.enum(["next", "previous"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(26),
});

async function validateEndpoint(endpoint: string, referenceAdapter: boolean) {
  try {
    return (await validateMcpEndpoint(endpoint, mcpEndpointOptions(referenceAdapter))).toString();
  } catch (error) {
    if (error instanceof McpEndpointError) throw new AppError(400, error.code);
    throw error;
  }
}

@Injectable()
export class McpService {
  private readonly config: AppConfig;
  private readonly key: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.key = credentialKeyFromBase64(this.config.MCP_CREDENTIAL_KEY_BASE64);
  }

  async collection(institutionId: string | null, input: McpCollectionQuery) {
    const query = collectionQuery.parse(input);
    const params: unknown[] = [];
    const filters: string[] = [];
    const bind = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };
    const owner = institutionId ?? query.owner;
    if (owner === "platform") {
      filters.push("c.owner_scope = 'platform'");
    } else if (owner && owner !== "all") {
      filters.push(`c.owner_scope = 'institution' and c.institution_id = ${bind(owner)}`);
    }
    if (query.search) {
      filters.push(`c.name ilike ${bind("%" + query.search.replace(/[\\%_]/g, "\\$&") + "%")}`);
    }
    if (query.health) filters.push(`c.status = ${bind(query.health)}`);
    const where = filters.length ? `where ${filters.join(" and ")}` : "";

    if (isNumberedPageQuery(input)) {
      const window = parsePageWindow(input);
      const totals = await this.dataSource.query<Array<{ count: number }>>(
        `select count(*)::int as count from public.mcp_connections c ${where}`,
        params,
      );
      const total = totals.at(0);
      const totalItems = total?.count ?? 0;
      const page = effectivePage(window.page, totalItems, window.pageSize);
      const rows = await this.dataSource.query<ManagedConnectionRow[]>(
        `${managedConnections} ${where}
         order by c.name asc, c.id asc
         limit $${String(params.length + 1)} offset $${String(params.length + 2)}`,
        [...params, window.pageSize, numberedPageOffset(page, window.pageSize)],
      );
      return {
        ...numberedPage({
          items: rows.map(connectionItem),
          page,
          pageSize: window.pageSize,
          totalItems,
        }),
        totalCount: totalItems,
      };
    }

    const countParams = [...params];
    const backwards = query.cursorDirection === "previous";
    const order = backwards ? "desc" : "asc";
    const comparison = backwards ? "<" : ">";
    if (query.cursorId && query.cursorValue) {
      filters.push(
        `(c.name, c.id) ${comparison} (${bind(query.cursorValue)}, ${bind(query.cursorId)})`,
      );
    }
    const pageWhere = filters.length ? `where ${filters.join(" and ")}` : "";
    const limit = bind(query.limit);
    const [rows, totals] = await Promise.all([
      this.dataSource.query<ManagedConnectionRow[]>(
        `${managedConnections} ${pageWhere} order by c.name ${order}, c.id ${order} limit ${limit}`,
        params,
      ),
      this.dataSource.query<Array<{ count: number }>>(
        `select count(*)::int as count from public.mcp_connections c ${where}`,
        countParams,
      ),
    ]);
    return { items: rows.map(connectionItem), totalCount: totals.at(0)?.count ?? 0 };
  }

  resolveInstitution(institutionId?: string) {
    return resolveActiveInstitution(this.dataSource, institutionId);
  }

  async catalog(institutionId: string | null, input: McpCatalogQuery) {
    const query = catalogQuery.parse(input);
    const params: unknown[] = [];
    const filters: string[] = [];
    const bind = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };

    if (institutionId !== null) {
      filters.push(`c.owner_scope = 'institution' and c.institution_id = ${bind(institutionId)}`);
    } else if (query.owner === "platform") {
      filters.push("c.owner_scope = 'platform'");
    } else if (query.owner && query.owner !== "all") {
      filters.push(`c.owner_scope = 'institution' and c.institution_id = ${bind(query.owner)}`);
    }
    if (query.status === "active") filters.push("s.is_active = true");
    if (query.search) {
      filters.push(
        `(sr.name ilike ${bind("%" + query.search.replace(/[\\%_]/g, "\\$&") + "%")}
          or sr.description ilike $${String(params.length)})`,
      );
    }
    const where = filters.length ? `where ${filters.join(" and ")}` : "";
    const window = parsePageWindow(input, { pageSize: 25 });
    const totals = await this.dataSource.query<Array<{ count: number }>>(
      `select count(*)::int as count
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         join public.mcp_skill_revisions sr
           on sr.skill_id = s.id and sr.revision = c.discovery_revision
         ${where}`,
      params,
    );
    const totalItems = totals.at(0)?.count ?? 0;
    const page = effectivePage(window.page, totalItems, window.pageSize);
    const rows = await this.dataSource.query<McpSkillCatalogRow[]>(
      `${catalogSelect}
        ${where}
        order by s.name asc, c.name asc, s.id asc
        limit $${String(params.length + 1)} offset $${String(params.length + 2)}`,
      [...params, window.pageSize, numberedPageOffset(page, window.pageSize)],
    );
    return {
      ...numberedPage({
        items: rows.map(catalogItem),
        page,
        pageSize: window.pageSize,
        totalItems,
      }),
      filtered: Boolean(query.search || query.owner),
    };
  }

  async catalogEntry(institutionId: string | null, skillId: string) {
    const params: unknown[] = [skillId];
    let scope = "";
    if (institutionId !== null) {
      params.push(institutionId);
      scope = `and c.owner_scope = 'institution' and c.institution_id = $2`;
    }
    const rows = await this.dataSource.query<McpSkillCatalogDetailRow[]>(
      `select s.id, s.connection_id, c.name as connection_name,
              c.owner_scope::text as connection_owner_scope,
              c.institution_id as connection_institution_id,
              i.slug::text as institution_slug, i.name as institution_name,
              i.status::text as institution_status, c.status::text as connection_status,
              c.discovery_revision, c.published_revision, sr.uri, sr.name, sr.description,
              sr.instructions, sr.digest, sr.revision, s.is_active, sr.resources,
              jsonb_array_length(sr.resources) as resource_count, s.updated_at
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         join public.mcp_skill_revisions sr
           on sr.skill_id = s.id and sr.revision = c.discovery_revision
         left join public.institutions i on i.id = c.institution_id
        where s.id = $1 ${scope}
        limit 1`,
      params,
    );
    const row = rows.at(0);
    if (!row) throw new AppError(404, "MCP_SKILL_NOT_FOUND");
    return {
      skill: catalogItem(row),
      instructions: row.instructions,
      resources: catalogResourceList(row.resources),
    };
  }

  async detail(
    institutionId: string | null,
    connectionId: string,
    input?: { page?: number | undefined; pageSize?: number | undefined },
  ) {
    const row = await this.managedConnection(institutionId, connectionId);
    const skills = await this.dataSource
      .query<
        Array<{
          id: string;
          uri: string;
          name: string;
          description: string;
          digest: string;
          revision: number;
          is_active: boolean;
          resources: unknown;
        }>
      >(
        `select s.id, sr.uri, sr.name, sr.description, sr.digest, sr.revision,
                s.is_active, sr.resources
           from public.mcp_skills s
           join public.mcp_skill_revisions sr
             on sr.skill_id = s.id and sr.revision = $2
          where s.connection_id = $1
          order by sr.name, sr.uri`,
        [connectionId, row.discovery_revision],
      )
      .catch(() => []);
    if (!input) {
      const tools = await this.dataSource.query<McpToolDetailRow[]>(
        `select id, name, qualified_name as "qualifiedName", description,
                input_schema as "inputSchema", capability_metadata as "capabilityMetadata",
                discovery_revision as "discoveryRevision", is_active as active,
                admin_disabled as "adminDisabled", operation_class as "operationClass"
           from public.mcp_tools
          where connection_id = $1 and discovery_revision = $2
          order by name, id`,
        [connectionId, row.discovery_revision],
      );
      return {
        connection: {
          ...connectionItem(row),
          referenceAdapter: row.reference_adapter,
          credentialStored: row.credential_stored,
          healthMetadata: row.health_metadata,
        },
        tools,
        skills,
      };
    }
    const pageSize = Math.min(Math.max(input.pageSize ?? 25, 1), 100);
    const totalRows = await this.dataSource.query<Array<{ count: string }>>(
      `select count(*)::text as count
         from public.mcp_tools
        where connection_id = $1 and discovery_revision = $2`,
      [connectionId, row.discovery_revision],
    );
    const totalRow = totalRows.at(0);
    const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
    const page = effectivePage(input.page ?? 1, totalItems, pageSize);
    const tools = await this.dataSource.query<McpToolDetailRow[]>(
      `select id, name, qualified_name as "qualifiedName", description,
              input_schema as "inputSchema", capability_metadata as "capabilityMetadata",
              discovery_revision as "discoveryRevision", is_active as active,
              admin_disabled as "adminDisabled", operation_class as "operationClass"
         from public.mcp_tools
        where connection_id = $1 and discovery_revision = $2
        order by name, id
        limit $3 offset $4`,
      [connectionId, row.discovery_revision, pageSize, numberedPageOffset(page, pageSize)],
    );
    return {
      connection: {
        ...connectionItem(row),
        referenceAdapter: row.reference_adapter,
        credentialStored: row.credential_stored,
        healthMetadata: row.health_metadata,
      },
      tools,
      skills,
      toolsPage: numberedPage({ items: tools, page, pageSize, totalItems }),
    };
  }

  async listConnections(institutionId: string): Promise<McpConnectionListRow[]> {
    return this.dataSource.query<McpConnectionListRow[]>(
      `select id, name, endpoint, reference_adapter, auth_type::text as auth_type,
              status::text as status, discovery_revision, published_revision,
              published_at, last_checked_at,
              owner_scope::text as owner_scope, institution_id, created_at, updated_at
         from public.mcp_connections
        where owner_scope = 'institution' and institution_id = $1
        order by created_at`,
      [institutionId],
    );
  }

  async listTools(institutionId: string): Promise<McpToolListRow[]> {
    return this.dataSource.query<McpToolListRow[]>(
      `select t.id, t.name, t.qualified_name, t.description, t.input_schema,
              t.discovery_revision, t.is_active, t.connection_id,
              c.name as connection_name, c.status::text as connection_status
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where c.owner_scope = 'institution' and c.institution_id = $1
        order by c.name, t.name`,
      [institutionId],
    );
  }

  async reference(institutionId: string | null) {
    const connections = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        status: string | null;
        owner_scope: "platform" | "institution";
        institution_id: string | null;
        institution_slug: string | null;
        institution_name: string | null;
        institution_status: "active" | "inactive" | null;
      }>
    >(
      `select c.id, c.name, c.status::text as status,
              c.owner_scope::text as owner_scope, c.institution_id,
              i.slug::text as institution_slug, i.name as institution_name,
              i.status::text as institution_status
         from public.mcp_runtime_connections c
         join public.institutions i on i.id = c.institution_id
        where ($1::uuid is null or c.institution_id = $1::uuid)
        order by c.name`,
      [institutionId],
    );
    if (connections.length === 0) return [];
    const tools = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        description: string | null;
        input_schema: unknown;
        connection_id: string;
      }>
    >(
      `select t.id, t.name, t.description, t.input_schema, t.connection_id
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.is_active and not t.admin_disabled
          and t.connection_id = any($1::uuid[])
          and t.discovery_revision = c.published_revision
        order by t.name`,
      [connections.map((connection) => connection.id)],
    );
    const toolsByConnection = new Map<
      string,
      Array<{
        id: string;
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
      }>
    >();
    for (const tool of tools) {
      const list = toolsByConnection.get(tool.connection_id) ?? [];
      list.push({
        id: tool.id,
        name: tool.name,
        description: tool.description ?? "",
        inputSchema:
          tool.input_schema && typeof tool.input_schema === "object"
            ? recordOf(tool.input_schema)
            : {},
      });
      toolsByConnection.set(tool.connection_id, list);
    }
    return connections.map((connection) => ({
      id: connection.id,
      name: connection.name,
      health:
        connection.status === "healthy" || connection.status === "unhealthy"
          ? connection.status
          : "unknown",
      owner: {
        ownerScope: connection.owner_scope,
        institutionId: connection.institution_id,
        institutionSlug: connection.institution_slug,
        institutionName: connection.institution_name,
        institutionStatus: connection.institution_status,
      },
      tools: toolsByConnection.get(connection.id) ?? [],
    }));
  }

  async createConnection(input: {
    actorId: string;
    institutionId: string | null;
    institutionSlug: string | null;
    portal?: "platform" | "workspace" | undefined;
    name: string;
    endpoint: string;
    referenceAdapter: boolean;
    authType: "none" | "bearer_token";
    bearerToken?: string | undefined;
  }) {
    const endpoint = await validateEndpoint(input.endpoint, input.referenceAdapter);
    if (input.authType === "bearer_token" && !input.bearerToken) {
      throw new AppError(400, "MCP_CREDENTIAL_REQUIRED");
    }
    const encrypted =
      input.authType === "bearer_token" && input.bearerToken
        ? encryptCredential(input.bearerToken, this.key)
        : null;
    let id: string;
    try {
      const rows = await this.dataSource.query<Array<{ create_mcp_connection: string }>>(
        `select public.create_mcp_connection(
           $1::uuid, $11::text, $2::uuid, $3::text, $4::text, $5::text,
           $6::boolean, $7::public.mcp_auth_type, $8::bytea, $9::bytea, $10::bytea
         ) as create_mcp_connection`,
        [
          input.actorId,
          input.institutionId,
          input.institutionSlug,
          input.name,
          endpoint,
          input.referenceAdapter,
          input.authType,
          encrypted?.ciphertext ?? null,
          encrypted?.iv ?? null,
          encrypted?.tag ?? null,
          input.portal ?? "workspace",
        ],
      );
      id = requiredValue(rows[0]?.create_mcp_connection);
    } catch (error) {
      throw this.mutationError(error);
    }
    return this.getConnection(input.institutionId, id);
  }

  async updateConnection(input: {
    actorId: string;
    institutionId: string | null;
    connectionId: string;
    name: string;
    endpoint: string;
    referenceAdapter: boolean;
    authType: "none" | "bearer_token";
    bearerToken?: string | undefined;
  }) {
    await this.managedConnection(input.institutionId, input.connectionId);
    const endpoint = await validateEndpoint(input.endpoint, input.referenceAdapter);
    const bearerToken = input.authType === "bearer_token" ? input.bearerToken : undefined;
    const encrypted = bearerToken ? encryptCredential(bearerToken, this.key) : null;

    const replace = input.authType === "none" || encrypted !== null;
    try {
      await this.dataSource.query(
        `select public.update_mcp_connection(
           $1::uuid, $2::uuid, $3::text, $4::text, $5::boolean,
           $6::public.mcp_auth_type, $7::boolean, $8::bytea, $9::bytea, $10::bytea
         )`,
        [
          input.actorId,
          input.connectionId,
          input.name,
          endpoint,
          input.referenceAdapter,
          input.authType,
          replace,
          encrypted?.ciphertext ?? null,
          encrypted?.iv ?? null,
          encrypted?.tag ?? null,
        ],
      );
    } catch (error) {
      throw this.mutationError(error);
    }
    return this.getConnection(input.institutionId, input.connectionId);
  }

  async deleteConnection(input: {
    actorId: string;
    institutionId: string | null;
    connectionId: string;
  }) {
    await this.managedConnection(input.institutionId, input.connectionId);
    await this.dataSource.query(`select public.delete_mcp_connection($1::uuid, $2::uuid)`, [
      input.actorId,
      input.connectionId,
    ]);
  }

  async setPublication(input: {
    actorId: string;
    institutionId: string | null;
    connectionId: string;
    published: boolean;
    expectedDiscoveryRevision?: number | null | undefined;
    expectedPublishedRevision?: number | null | undefined;
  }) {
    const managed = await this.managedConnection(input.institutionId, input.connectionId);
    if (input.published) {
      const rows = await this.dataSource.query<
        Array<{
          name: string;
          input_schema: Record<string, unknown> | null;
          capability_metadata: Record<string, unknown> | null;
          operation_class: string | null;
          is_active: boolean;
          admin_disabled: boolean;
        }>
      >(
        `select name, input_schema, capability_metadata, operation_class, is_active, admin_disabled
           from public.mcp_tools
          where connection_id = $1 and discovery_revision = $2
          order by name`,
        [input.connectionId, managed.discovery_revision],
      );
      const activeRows = rows.filter((row) => row.is_active && !row.admin_disabled);
      if (activeRows.length === 0) {
        throw new AppError(409, "MCP_PUBLICATION_DISCOVERY_REQUIRED");
      }
      const issues: Array<{ tool: string; issues: string[] }> = [];
      const contractTools = activeRows.map((row) => {
        const metadata =
          row.capability_metadata && typeof row.capability_metadata === "object"
            ? row.capability_metadata
            : {};
        const storedClass = operationClassSchema.safeParse(row.operation_class);
        const toolIssues = validateToolContract({
          name: row.name,
          metadata,
          inputSchema:
            row.input_schema && typeof row.input_schema === "object" ? row.input_schema : {},
          operationClass: storedClass.success ? storedClass.data : "unknown",
        });
        if (toolIssues.length > 0) issues.push({ tool: row.name, issues: toolIssues });
        return {
          name: row.name,
          operationClass: storedClass.success ? storedClass.data : ("unknown" as const),
          operationRole: readStringMetadata(metadata, "gov.gemastik/operationRole"),
          validationTool: readStringMetadata(metadata, "gov.gemastik/validationTool"),
          reconcileTool: readStringMetadata(metadata, "gov.gemastik/reconcileTool"),
        };
      });
      const referenceIssues = validateToolReferences(contractTools);
      for (const entry of referenceIssues) {
        const existing = issues.find((item) => item.tool === entry.name);
        if (existing) existing.issues.push(...entry.issues);
        else issues.push({ tool: entry.name, issues: entry.issues });
      }
      if (issues.length > 0) {
        throw new AppError(409, "MCP_PUBLICATION_CONTRACT_INVALID", { issues });
      }
    }
    const expectedRevision = input.published
      ? input.expectedDiscoveryRevision
      : (input.expectedPublishedRevision ?? input.expectedDiscoveryRevision);
    try {
      const rows = await this.dataSource.query<
        Array<{ set_mcp_connection_publication: Record<string, unknown> }>
      >(
        `select public.set_mcp_connection_publication(
           $1::uuid, $2::uuid, $3::boolean, $4::integer
         ) as set_mcp_connection_publication`,
        [input.actorId, input.connectionId, input.published, expectedRevision ?? null],
      );
      const result = rows.at(0)?.set_mcp_connection_publication;
      if (!result) throw new AppError(500, "MCP_PUBLICATION_FAILED");
      return {
        connection: await this.getConnection(input.institutionId, input.connectionId),
      };
    } catch (error) {
      const code = errorString(error, "code");
      const message = errorString(error, "message") ?? "";
      if (code === "40001" || message.includes("MCP_PUBLICATION_REVISION_CONFLICT")) {
        throw new AppError(409, "MCP_PUBLICATION_REVISION_CONFLICT");
      }
      if (message.includes("MCP_PUBLICATION_DISCOVERY_REQUIRED")) {
        throw new AppError(409, "MCP_PUBLICATION_DISCOVERY_REQUIRED");
      }
      if (message.includes("MCP_PUBLICATION_CONTRACT_INVALID")) {
        throw new AppError(409, "MCP_PUBLICATION_CONTRACT_INVALID");
      }
      if (code === "42501") throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
      if (message.includes("MCP_CONNECTION_NOT_FOUND")) {
        throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
      }
      throw error;
    }
  }

  private mutationError(error: unknown): unknown {
    const code = errorString(error, "code");
    const constraint = errorString(error, "constraint") ?? "";
    const message = errorString(error, "message") ?? "";
    if (
      code === "23505" &&
      (message.includes("MCP_ENDPOINT_ALREADY_REGISTERED") ||
        constraint === "mcp_connections_endpoint_identity_key" ||
        message.includes("mcp_connections_endpoint_identity_key"))
    ) {
      return new AppError(409, "MCP_ENDPOINT_ALREADY_REGISTERED");
    }
    if (code === "23505" && /mcp_connections_(institution|platform)_name_key/.test(message)) {
      return new AppError(409, "MCP_CONNECTION_NAME_CONFLICT");
    }
    return error;
  }

  async discover(input: { actorId: string; institutionId: string | null; connectionId: string }) {
    const secret = await this.loadSecret(input.institutionId, input.connectionId);
    try {
      const result = await discoverConnection(secret, this.key);
      const revision = await this.dataSource.query<Array<{ replace_mcp_discovery_v2: number }>>(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, $5::text, $6::jsonb, $7::jsonb
         )`,
        [
          input.actorId,
          input.connectionId,
          JSON.stringify(result.tools),
          JSON.stringify(result.skills),
          result.protocolRevision,
          JSON.stringify(result.serverCapabilities),
          JSON.stringify(result.health),
        ],
      );

      await this.dataSource.query(`select public.remap_legacy_service_drafts($1::uuid)`, [
        input.connectionId,
      ]);
      return {
        revision: revision.at(0)?.replace_mcp_discovery_v2,
        tools: result.tools,
        skills: result.skills,
        protocolRevision: result.protocolRevision,
        serverCapabilities: result.serverCapabilities,
        health: result.health,
      };
    } catch (error) {
      const health = {
        status: "unhealthy",
        checkedAt: new Date().toISOString(),
        code: errorString(error, "code") ?? "MCP_UNAVAILABLE",
      };
      await this.dataSource.query(
        `select public.record_mcp_health($1::uuid, $2::uuid, 'unhealthy'::public.connection_status, $3::jsonb)`,
        [input.actorId, input.connectionId, JSON.stringify(health)],
      );
      throw new AppError(502, "MCP_DISCOVERY_FAILED", health);
    }
  }

  async testConnection(input: {
    actorId: string;
    institutionId: string | null;
    connectionId: string;
  }) {
    const secret = await this.loadSecret(input.institutionId, input.connectionId);
    const health = await checkConnection(secret, this.key);
    await this.dataSource.query(
      `select public.record_mcp_health($1::uuid, $2::uuid, $3::public.connection_status, $4::jsonb)`,
      [input.actorId, input.connectionId, health.status, JSON.stringify(health)],
    );
    return health;
  }

  async setToolActive(input: {
    actorId: string;
    institutionId: string | null;
    toolId: string;
    connectionId: string;
    isActive: boolean;
  }) {
    const rows = await this.dataSource.query<Array<{ connection_id: string }>>(
      `select t.connection_id
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.id = $1
          and t.discovery_revision = c.discovery_revision
          and c.id = $3
          and ($2::uuid is null or (c.institution_id = $2 and c.owner_scope = 'institution'))`,
      [input.toolId, input.institutionId, input.connectionId],
    );
    if (!rows[0]) throw new AppError(404, "MCP_TOOL_NOT_FOUND");
    await this.dataSource.query(
      `select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, $4::boolean)`,
      [input.actorId, rows[0].connection_id, input.toolId, input.isActive],
    );
    return { ok: true };
  }

  async setSkillActive(input: {
    actorId: string;
    institutionId: string | null;
    connectionId: string;
    skillId: string;
    isActive: boolean;
  }) {
    await this.managedConnection(input.institutionId, input.connectionId);
    await this.dataSource.query(
      `select public.set_mcp_skill_active($1::uuid, $2::uuid, $3::uuid, $4::boolean)`,
      [input.actorId, input.connectionId, input.skillId, input.isActive],
    );
    return { ok: true };
  }

  async testTool(input: {
    institutionId: string | null;
    toolId: string;
    connectionId: string;
    args: Record<string, unknown>;
  }) {
    const tools = await this.dataSource.query<
      Array<{
        name: string;
        connection_id: string;
        is_active: boolean;
        admin_disabled: boolean;
        input_schema: Record<string, unknown>;
      }>
    >(
      `select t.name, t.connection_id, t.is_active, t.admin_disabled, t.input_schema
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.id = $1 and t.discovery_revision = c.discovery_revision
          and c.id = $3
          and ($2::uuid is null or (c.institution_id = $2 and c.owner_scope = 'institution'))`,
      [input.toolId, input.institutionId, input.connectionId],
    );
    const tool = tools.at(0);
    if (!tool) throw new AppError(404, "MCP_TOOL_NOT_FOUND");
    if (!tool.is_active || tool.admin_disabled) throw new AppError(409, "TOOL_INACTIVE");
    try {
      const { AjvJsonSchemaValidator } =
        await import("@modelcontextprotocol/server/validators/ajv");
      const validate = new AjvJsonSchemaValidator().getValidator(tool.input_schema);
      if (!validate(input.args).valid) throw new Error("Invalid arguments");
    } catch {
      throw new AppError(400, "TOOL_SCHEMA_INVALID");
    }
    const secret = await this.loadSecret(input.institutionId, tool.connection_id);
    try {
      const result = await callTool(secret, this.key, tool.name, input.args);
      return {
        status: isRecord(result) && result["isError"] === true ? "error" : "success",
        result,
        retryable: false,
      };
    } catch {
      return { status: "unknown", error: "MCP_UNAVAILABLE", retryable: false };
    }
  }

  async callToolById(input: {
    institutionId: string;
    toolId: string;
    args: Record<string, unknown>;
  }) {
    const rows = await this.dataSource.query<Array<{ name: string; connection_id: string }>>(
      `select t.name, t.connection_id
         from public.mcp_tools t
         join public.mcp_runtime_connections c on c.id = t.connection_id
        where t.id = $1 and c.institution_id = $2
          and t.is_active
          and not t.admin_disabled
          and t.discovery_revision = c.published_revision`,
      [input.toolId, input.institutionId],
    );
    if (!rows[0]) throw new AppError(404, "MCP_TOOL_NOT_FOUND");
    const secret = await this.loadSecret(input.institutionId, rows[0].connection_id);
    return callTool(secret, this.key, rows[0].name, input.args);
  }

  private async managedConnection(institutionId: string | null, connectionId: string) {
    const rows = await this.dataSource.query<ManagedConnectionRow[]>(
      `${managedConnections}
        where c.id = $1
          and ($2::uuid is null or (c.institution_id = $2 and c.owner_scope = 'institution'))`,
      [connectionId, institutionId],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
    return row;
  }

  private async getConnection(institutionId: string | null, connectionId: string) {
    const row = await this.managedConnection(institutionId, connectionId);
    return {
      ...connectionItem(row),
      referenceAdapter: row.reference_adapter,
      credentialStored: row.credential_stored,
      healthMetadata: row.health_metadata,
      ownerScope: row.owner_scope,
      institutionId: row.institution_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async loadSecret(
    institutionId: string | null,
    connectionId: string,
  ): Promise<McpConnectionSecret> {
    const rows = await this.dataSource.query<ConnectionRow[]>(
      `select * from public.mcp_connections
        where id = $1
          and ($2::uuid is null or (institution_id = $2 and owner_scope = 'institution'))`,
      [connectionId, institutionId],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
    return {
      id: row.id,
      endpoint: row.endpoint,
      referenceAdapter: row.reference_adapter,
      authType: row.auth_type,
      encryptedCredential: row.encrypted_credential,
      credentialIv: row.credential_iv,
      credentialTag: row.credential_tag,
    };
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
