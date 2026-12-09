import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import {
  callTool,
  checkConnection,
  discoverTools,
  type McpConnectionSecret,
} from "./mcp.gateway";
import {
  credentialKeyFromBase64,
  encryptCredential,
} from "./mcp.crypto";
import { validateMcpEndpoint, mcpEndpointOptions } from "./mcp.endpoint";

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

  async listConnections(institutionId: string) {
    return this.dataSource.query(
      `select id, name, endpoint, reference_adapter, auth_type::text as auth_type,
              status::text as status, discovery_revision, last_checked_at,
              owner_scope::text as owner_scope, institution_id, created_at, updated_at
         from public.mcp_connections
        where owner_scope = 'institution' and institution_id = $1
        order by created_at`,
      [institutionId],
    );
  }

  async listTools(institutionId: string) {
    return this.dataSource.query(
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
         from public.mcp_connections c
         left join public.institutions i on i.id = c.institution_id
        where $1::uuid is null
           or (c.owner_scope = 'institution' and c.institution_id = $1::uuid)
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
      `select id, name, description, input_schema, connection_id
         from public.mcp_tools
        where is_active = true and connection_id = any($1::uuid[])
        order by name`,
      [connections.map((connection) => connection.id)],
    );
    const toolsByConnection = new Map<string, Array<{
      id: string;
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
    }>>();
    for (const tool of tools) {
      const list = toolsByConnection.get(tool.connection_id) ?? [];
      list.push({
        id: tool.id,
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.input_schema && typeof tool.input_schema === "object"
          ? tool.input_schema as Record<string, unknown>
          : {},
      });
      toolsByConnection.set(tool.connection_id, list);
    }
    return connections.map((connection) => ({
      id: connection.id,
      name: connection.name,
      health: connection.status === "healthy" || connection.status === "unhealthy"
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
    institutionId: string;
    institutionSlug: string;
    name: string;
    endpoint: string;
    referenceAdapter: boolean;
    authType: "none" | "bearer_token";
    bearerToken?: string;
  }) {
    await validateMcpEndpoint(
      input.endpoint,
      mcpEndpointOptions(input.referenceAdapter),
    );
    const encrypted =
      input.authType === "bearer_token" && input.bearerToken
        ? encryptCredential(input.bearerToken, this.key)
        : null;
    const rows = await this.dataSource.query<Array<{ create_mcp_connection: string }>>(
      `select public.create_mcp_connection(
         $1::uuid, 'workspace', $2::uuid, $3::text, $4::text, $5::text,
         $6::boolean, $7::public.mcp_auth_type, $8::bytea, $9::bytea, $10::bytea
       ) as create_mcp_connection`,
      [
        input.actorId,
        input.institutionId,
        input.institutionSlug,
        input.name,
        input.endpoint,
        input.referenceAdapter,
        input.authType,
        encrypted?.ciphertext ?? null,
        encrypted?.iv ?? null,
        encrypted?.tag ?? null,
      ],
    );
    const id = rows[0]?.create_mcp_connection;
    return this.getConnection(institutionIdOrThrow(input.institutionId), id);
  }

  async updateConnection(input: {
    actorId: string;
    institutionId: string;
    connectionId: string;
    name: string;
    endpoint: string;
    referenceAdapter: boolean;
    authType: "none" | "bearer_token";
    bearerToken?: string;
  }) {
    await this.assertOwned(input.institutionId, input.connectionId);
    await validateMcpEndpoint(
      input.endpoint,
      mcpEndpointOptions(input.referenceAdapter),
    );
    const replace = input.authType === "bearer_token" && Boolean(input.bearerToken);
    const encrypted = replace
      ? encryptCredential(input.bearerToken!, this.key)
      : null;
    await this.dataSource.query(
      `select public.update_mcp_connection(
         $1::uuid, $2::uuid, $3::text, $4::text, $5::boolean,
         $6::public.mcp_auth_type, $7::boolean, $8::bytea, $9::bytea, $10::bytea
       )`,
      [
        input.actorId,
        input.connectionId,
        input.name,
        input.endpoint,
        input.referenceAdapter,
        input.authType,
        replace,
        encrypted?.ciphertext ?? null,
        encrypted?.iv ?? null,
        encrypted?.tag ?? null,
      ],
    );
    return this.getConnection(input.institutionId, input.connectionId);
  }

  async deleteConnection(input: {
    actorId: string;
    institutionId: string;
    connectionId: string;
  }) {
    await this.assertOwned(input.institutionId, input.connectionId);
    await this.dataSource.query(
      `select public.delete_mcp_connection($1::uuid, $2::uuid)`,
      [input.actorId, input.connectionId],
    );
  }

  async discover(input: {
    actorId: string;
    institutionId: string;
    connectionId: string;
  }) {
    const secret = await this.loadSecret(input.institutionId, input.connectionId);
    try {
      const result = await discoverTools(secret, this.key);
      const revision = await this.dataSource.query<Array<{ replace_mcp_discovery: number }>>(
        `select public.replace_mcp_discovery($1::uuid, $2::uuid, $3::jsonb, $4::jsonb)`,
        [
          input.actorId,
          input.connectionId,
          JSON.stringify(result.tools),
          JSON.stringify(result.health),
        ],
      );
      return {
        revision: revision[0]?.replace_mcp_discovery,
        tools: result.tools,
        health: result.health,
      };
    } catch (error) {
      const health = {
        status: "unhealthy",
        checkedAt: new Date().toISOString(),
        code: (error as { code?: string }).code ?? "MCP_UNAVAILABLE",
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
    institutionId: string;
    connectionId: string;
  }) {
    const secret = await this.loadSecret(input.institutionId, input.connectionId);
    const health = await checkConnection(secret, this.key);
    await this.dataSource.query(
      `select public.record_mcp_health($1::uuid, $2::uuid, $3::public.connection_status, $4::jsonb)`,
      [
        input.actorId,
        input.connectionId,
        health.status,
        JSON.stringify(health),
      ],
    );
    return health;
  }

  async setToolActive(input: {
    actorId: string;
    institutionId: string;
    toolId: string;
    isActive: boolean;
  }) {
    const rows = await this.dataSource.query<Array<{ connection_id: string }>>(
      `select t.connection_id
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.id = $1 and c.institution_id = $2 and c.owner_scope = 'institution'`,
      [input.toolId, input.institutionId],
    );
    if (!rows[0]) throw new AppError(404, "MCP_TOOL_NOT_FOUND");
    await this.dataSource.query(
      `select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, $4::boolean)`,
      [input.actorId, rows[0].connection_id, input.toolId, input.isActive],
    );
    return { ok: true };
  }

  async callToolById(input: {
    institutionId: string;
    toolId: string;
    args: Record<string, unknown>;
  }) {
    const rows = await this.dataSource.query<
      Array<{ name: string; connection_id: string }>
    >(
      `select t.name, t.connection_id
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.id = $1 and c.institution_id = $2 and c.owner_scope = 'institution'`,
      [input.toolId, input.institutionId],
    );
    if (!rows[0]) throw new AppError(404, "MCP_TOOL_NOT_FOUND");
    const secret = await this.loadSecret(input.institutionId, rows[0].connection_id);
    return callTool(secret, this.key, rows[0].name, input.args);
  }

  private async getConnection(institutionId: string, connectionId: string) {
    const rows = await this.dataSource.query<ConnectionRow[]>(
      `select * from public.mcp_connections where id = $1 and institution_id = $2`,
      [connectionId, institutionId],
    );
    const row = rows[0];
    if (!row) throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
    return {
      id: row.id,
      name: row.name,
      endpoint: row.endpoint,
      referenceAdapter: row.reference_adapter,
      authType: row.auth_type,
      status: row.status,
      healthMetadata: row.health_metadata,
      discoveryRevision: row.discovery_revision,
      lastCheckedAt: row.last_checked_at,
      ownerScope: row.owner_scope,
      institutionId: row.institution_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async assertOwned(institutionId: string, connectionId: string) {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.mcp_connections
        where id = $1 and institution_id = $2 and owner_scope = 'institution'`,
      [connectionId, institutionId],
    );
    if (!rows[0]) throw new AppError(404, "MCP_CONNECTION_NOT_FOUND");
  }

  private async loadSecret(
    institutionId: string,
    connectionId: string,
  ): Promise<McpConnectionSecret> {
    const rows = await this.dataSource.query<ConnectionRow[]>(
      `select * from public.mcp_connections
        where id = $1 and institution_id = $2 and owner_scope = 'institution'`,
      [connectionId, institutionId],
    );
    const row = rows[0];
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

function institutionIdOrThrow(value: string): string {
  if (!value) throw new AppError(500, "INSTITUTION_ID_MISSING");
  return value;
}
