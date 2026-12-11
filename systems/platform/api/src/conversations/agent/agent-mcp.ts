import { MCPServerStreamableHttp, createMCPToolStaticFilter, type MCPServer } from "@openai/agents";
import { InjectDataSource } from "@nestjs/typeorm";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import type { AppConfig } from "../../config/configuration";
import { decryptCredential } from "../../mcp/mcp.crypto";
import { callTool, type McpConnectionSecret } from "../../mcp/mcp.gateway";

type ConnectionRow = {
  id: string;
  name: string;
  endpoint: string;
  reference_adapter: boolean;
  auth_type: "none" | "bearer_token";
  encrypted_credential: Buffer | null;
  credential_iv: Buffer | null;
  credential_tag: Buffer | null;
  discovery_revision: number;
  institution_id: string | null;
  owner_scope: "platform" | "institution";
};

type ToolRow = {
  id: string;
  connection_id: string;
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  capability_metadata: Record<string, unknown>;
};

export type AgentMcpTool = {
  id: string;
  connectionId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capabilityMetadata: Record<string, unknown>;
};

export type AgentMcpConnection = {
  id: string;
  name: string;
  tools: AgentMcpTool[];
  readOnlyTools: AgentMcpTool[];
  secret: McpConnectionSecret;
};

const MUTATION_PATTERN =
  /(^|[._])(create|update|delete|submit|cancel|approve|reject|verify|remove|patch|replace|purge)_/i;

export function isMutationTool(name: string): boolean {
  return MUTATION_PATTERN.test(name);
}

export function toolName(name: string): string {
  return name.replace(/\s/g, "_").replace(/[^a-zA-Z0-9]/g, "_");
}

@Injectable()
export class AgentMcpLoader {
  private readonly config: AppConfig;
  private readonly key: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.key = Buffer.from(this.config.MCP_CREDENTIAL_KEY_BASE64, "base64");
  }

  async load(institutionId: string | null): Promise<AgentMcpConnection[]> {
    const connections = await this.dataSource.query<ConnectionRow[]>(
      `select id, name, endpoint, reference_adapter, auth_type,
              encrypted_credential, credential_iv, credential_tag,
              discovery_revision, institution_id, owner_scope::text as owner_scope
         from public.mcp_connections
        where owner_scope = 'platform'
           or (owner_scope = 'institution' and institution_id = $1)
        order by name, id`,
      [institutionId],
    );
    if (connections.length === 0) return [];
    const tools = await this.dataSource.query<ToolRow[]>(
      `select t.id, t.connection_id, t.name, t.description, t.input_schema,
              t.capability_metadata
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where c.id = any($1::uuid[])
          and t.is_active
          and t.discovery_revision = c.discovery_revision
        order by t.name`,
      [connections.map((connection) => connection.id)],
    );
    const toolsByConnection = new Map<string, AgentMcpTool[]>();
    for (const tool of tools) {
      const list = toolsByConnection.get(tool.connection_id) ?? [];
      list.push({
        id: tool.id,
        connectionId: tool.connection_id,
        name: tool.name,
        description: tool.description,
        inputSchema: tool.input_schema,
        capabilityMetadata: tool.capability_metadata,
      });
      toolsByConnection.set(tool.connection_id, list);
    }
    return connections.map((connection) => {
      const list = toolsByConnection.get(connection.id) ?? [];
      return {
        id: connection.id,
        name: connection.name,
        tools: list,
        readOnlyTools: list.filter((tool) => !isMutationTool(tool.name)),
        secret: {
          id: connection.id,
          endpoint: connection.endpoint,
          referenceAdapter: connection.reference_adapter,
          authType: connection.auth_type,
          encryptedCredential: connection.encrypted_credential,
          credentialIv: connection.credential_iv,
          credentialTag: connection.credential_tag,
        },
      };
    });
  }

  private bearer(connection: AgentMcpConnection): string | undefined {
    if (
      connection.secret.authType !== "bearer_token" ||
      !connection.secret.encryptedCredential ||
      !connection.secret.credentialIv ||
      !connection.secret.credentialTag
    ) {
      return undefined;
    }
    return decryptCredential(
      {
        ciphertext: connection.secret.encryptedCredential,
        iv: connection.secret.credentialIv,
        tag: connection.secret.credentialTag,
      },
      this.key,
    );
  }

  mcpServer(connection: AgentMcpConnection): MCPServer {
    const allowed = connection.readOnlyTools.map((tool) => tool.name);
    const bearer = this.bearer(connection);
    return new MCPServerStreamableHttp({
      url: connection.secret.endpoint,
      name: `institution-mcp-${connection.id}`,
      cacheToolsList: false,
      toolFilter: createMCPToolStaticFilter({ allowed }),
      requestInit: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    });
  }

  async call(
    connection: AgentMcpConnection,
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    return callTool(connection.secret, this.key, name, args);
  }

  findTool(
    connections: AgentMcpConnection[],
    name: string,
  ): { connection: AgentMcpConnection; tool: AgentMcpTool } | null {
    for (const connection of connections) {
      const tool = connection.tools.find((candidate) => candidate.name === name);
      if (tool) return { connection, tool };
    }
    return null;
  }
}
