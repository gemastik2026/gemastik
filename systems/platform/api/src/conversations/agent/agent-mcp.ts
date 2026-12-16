import { MCPServerStreamableHttp, createMCPToolStaticFilter, type MCPServer } from "@openai/agents";
import { InjectDataSource } from "@nestjs/typeorm";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import type { AppConfig } from "../../config/configuration";
import { decryptCredential } from "../../mcp/mcp.crypto";
import {
  callTool,
  probeServiceEndpoint,
  type McpConnectionSecret,
  type ServiceProbeResult,
} from "../../mcp/mcp.gateway";
import {
  META_OPERATION_CLASS,
  operationClassSchema,
  readDocumentPolicy,
  readReviewMetadata,
  readStringMetadata,
  validateToolContract,
  validateToolReferences,
  type DocumentPolicy,
  type OperationClass,
  type ReviewMetadata,
} from "./service-contract";
import { readFormContract, readFormUiResource, type FormContract } from "./form-contract";
import type { SkillCatalogEntry } from "./skill-runtime";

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
  institution_name: string | null;
  owner_scope: "platform" | "institution";
  protocol_revision: string | null;
  server_capabilities: Record<string, unknown> | null;
  skills_revision: number;
};

type ToolRow = {
  id: string;
  connection_id: string;
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  capability_metadata: Record<string, unknown>;
};

type SkillRow = {
  id: string;
  connection_id: string;
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  revision: number;
  public_metadata?: Record<string, unknown> | null;
  resources: AgentMcpSkillResource[];
  is_active: boolean;
};

export type AgentMcpSkillResource = {
  uri: string;
  path: string;
  mimeType: string;
  byteSize: number;
  content: string;
};

export type AgentMcpSkill = {
  id: string;
  connectionId: string;
  connectionName: string;
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  revision: number;
  publicMetadata: Record<string, unknown>;
  resources: AgentMcpSkillResource[];
};

export type AgentMcpAppProjection = {
  schemaVersion: 1;
  view: "search" | "status";
  skillUri: string;
  openerTool: string;
  resourceUri: string;
  operations: {
    status?: string;
    search?: string;
    statistics?: string;
  };
  appTools: string[];
};

export type AgentMcpTool = {
  id: string;
  connectionId: string;
  connectionName: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capabilityMetadata: Record<string, unknown>;
  operationClass: OperationClass;
  operationRole: string | null;
  /** True when only the platform may call the tool (for example reconciliation). */
  platformOnly: boolean;
  reviewMetadata: ReviewMetadata | null;
  documentPolicy: DocumentPolicy;
  validationTool: string | null;
  reconcileTool: string | null;
  formContract: FormContract | null;
  formUiResource: string | null;
  mcpApp: AgentMcpAppProjection | null;
};

export type AgentMcpConnection = {
  id: string;
  name: string;
  protocolRevision: string | null;
  capabilities: Record<string, unknown>;
  tools: AgentMcpTool[];
  readOnlyTools: AgentMcpTool[];
  transactionTools: AgentMcpTool[];
  skills: AgentMcpSkill[];
  secret: McpConnectionSecret;
};

export function toolName(name: string): string {
  return name.replace(/\s/g, "_").replace(/[^a-zA-Z0-9]/g, "_");
}

/**
 * Parse the local `gov.gemastik/mcpApp` projection. Only read views are
 * accepted here; form apps are driven by the draft contract.
 */
function readMcpApp(metadata: Record<string, unknown>): AgentMcpAppProjection | null {
  const raw = metadata["gov.gemastik/mcpApp"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.schemaVersion !== 1) return null;
  if (value.view !== "search" && value.view !== "status") return null;
  for (const key of ["skillUri", "openerTool", "resourceUri"] as const) {
    if (typeof value[key] !== "string" || value[key].length === 0) return null;
  }
  const operations =
    value.operations && typeof value.operations === "object" && !Array.isArray(value.operations)
      ? (value.operations as Record<string, unknown>)
      : {};
  const operation = (key: string): string | undefined => {
    const entry = operations[key];
    return typeof entry === "string" && entry.length > 0 ? entry : undefined;
  };
  const appTools = Array.isArray(value.appTools)
    ? value.appTools.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    schemaVersion: 1,
    view: value.view,
    skillUri: value.skillUri as string,
    openerTool: value.openerTool as string,
    resourceUri: value.resourceUri as string,
    operations: {
      ...(operation("status") ? { status: operation("status") } : {}),
      ...(operation("search") ? { search: operation("search") } : {}),
      ...(operation("statistics") ? { statistics: operation("statistics") } : {}),
    },
    appTools,
  };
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

  async load(
    institutionId: string | null,
    connectionIds?: string[],
  ): Promise<AgentMcpConnection[]> {
    // A global citizen conversation may discover services from every active
    // institution, but it must never preload every connection. The caller
    // passes the one connection of the active skill; a missing id yields no
    // connection rather than a global default.
    if (institutionId === null && !connectionIds) return [];
    const connections = await this.dataSource.query<ConnectionRow[]>(
      `select c.id, c.name, c.endpoint, c.reference_adapter, c.auth_type,
              c.encrypted_credential, c.credential_iv, c.credential_tag,
              c.discovery_revision, c.institution_id, i.name as institution_name,
              c.owner_scope::text as owner_scope,
              c.protocol_revision, c.server_capabilities, c.skills_revision
         from public.mcp_runtime_connections c
         join public.institutions i on i.id = c.institution_id
        where ($1::uuid is null or c.institution_id = $1)
          and ($2::uuid[] is null or c.id = any($2::uuid[]))
        order by c.name, c.id`,
      [institutionId, connectionIds ?? null],
    );
    if (connections.length === 0) return [];
    const tools = await this.dataSource.query<ToolRow[]>(
      `select t.id, t.connection_id, t.name, t.description, t.input_schema,
              t.capability_metadata
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where c.id = any($1::uuid[])
          and t.is_active
          and not t.admin_disabled
          and t.discovery_revision = c.published_revision
        order by t.name`,
      [connections.map((connection) => connection.id)],
    );
    const skills = await this.dataSource
      .query<SkillRow[]>(
        `select s.id, s.connection_id, sr.uri, sr.name, sr.description,
                sr.instructions, sr.digest, sr.revision, sr.public_metadata,
                sr.resources, s.is_active
           from public.mcp_skills s
           join public.mcp_skill_revisions sr on sr.skill_id = s.id
           join public.mcp_connections c on c.id = s.connection_id
          where s.connection_id = any($1::uuid[])
            and s.is_active
            and not s.admin_disabled
            and sr.revision = c.published_revision
          order by sr.name, sr.uri`,
        [connections.map((connection) => connection.id)],
      )
      .catch(() => [] as SkillRow[]);
    const toolsByConnection = new Map<string, AgentMcpTool[]>();
    for (const tool of tools) {
      const connection = connections.find((candidate) => candidate.id === tool.connection_id);
      if (!connection) continue;
      const list = toolsByConnection.get(tool.connection_id) ?? [];
      const metadata = tool.capability_metadata;
      const parsedClass = operationClassSchema.safeParse(metadata[META_OPERATION_CLASS]);
      const operationClass = parsedClass.success ? parsedClass.data : ("unknown" as const);
      const issues = validateToolContract({
        name: tool.name,
        metadata,
        inputSchema: tool.input_schema,
        operationClass,
      });
      // A tool that does not pass the published contract never enters the
      // runtime, even if a stored row predates publication validation.
      if (issues.length > 0 || operationClass === "unknown") continue;
      const operationRole = readStringMetadata(metadata, "gov.gemastik/operationRole");
      list.push({
        id: tool.id,
        connectionId: tool.connection_id,
        connectionName: connection.institution_name ?? connection.name,
        name: tool.name,
        description: tool.description,
        inputSchema: tool.input_schema,
        capabilityMetadata: metadata,
        operationClass,
        operationRole,
        platformOnly: operationRole === "reconciliation",
        reviewMetadata: readReviewMetadata(metadata),
        documentPolicy: readDocumentPolicy(metadata),
        validationTool: readStringMetadata(metadata, "gov.gemastik/validationTool"),
        reconcileTool: readStringMetadata(metadata, "gov.gemastik/reconcileTool"),
        formContract: readFormContract(metadata),
        formUiResource: readFormUiResource(metadata),
        mcpApp: readMcpApp(metadata),
      });
      toolsByConnection.set(tool.connection_id, list);
    }
    for (const list of toolsByConnection.values()) {
      const invalid = new Map(
        validateToolReferences(list).map((entry) => [entry.name, entry.issues]),
      );
      const valid = list.filter((tool) => !invalid.has(tool.name));
      const names = new Set<string>();
      const unique = valid.filter((tool) => {
        if (names.has(tool.name)) return false;
        names.add(tool.name);
        return true;
      });
      list.splice(0, list.length, ...unique);
    }
    const skillsByConnection = new Map<string, AgentMcpSkill[]>();
    for (const skill of skills) {
      const connection = connections.find((candidate) => candidate.id === skill.connection_id);
      if (!connection) continue;
      const list = skillsByConnection.get(skill.connection_id) ?? [];
      list.push({
        id: skill.id,
        connectionId: skill.connection_id,
        connectionName: connection.institution_name ?? connection.name,
        uri: skill.uri,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        digest: skill.digest,
        revision: skill.revision,
        publicMetadata:
          skill.public_metadata &&
          typeof skill.public_metadata === "object" &&
          !Array.isArray(skill.public_metadata)
            ? skill.public_metadata
            : {},
        resources: Array.isArray(skill.resources) ? skill.resources : [],
      });
      skillsByConnection.set(skill.connection_id, list);
    }
    return connections.map((connection) => {
      const list = toolsByConnection.get(connection.id) ?? [];
      return {
        id: connection.id,
        name: connection.institution_name ?? connection.name,
        protocolRevision: connection.protocol_revision,
        capabilities: connection.server_capabilities ?? {},
        tools: list,
        readOnlyTools: list.filter((tool) => tool.operationClass === "read" && !tool.platformOnly),
        transactionTools: list.filter((tool) => tool.operationClass === "transaction"),
        skills: skillsByConnection.get(connection.id) ?? [],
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

  mcpServer(connection: AgentMcpConnection, allowedNames?: string[]): MCPServer {
    // Only verified read operations are exposed directly. Draft and
    // transaction operations are always generated platform tools so the model
    // cannot bypass the review gate.
    const permitted = new Set(allowedNames ?? connection.readOnlyTools.map((tool) => tool.name));
    const allowed = connection.readOnlyTools
      .map((tool) => tool.name)
      .filter((name) => permitted.has(name));
    const bearer = this.bearer(connection);
    const server = new MCPServerStreamableHttp({
      url: connection.secret.endpoint,
      name: `institution-mcp-${connection.id}`,
      cacheToolsList: false,
      toolFilter: createMCPToolStaticFilter({ allowed }),
      requestInit: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    });
    // The static filter controls the advertised tool list; this guard also
    // rejects a direct call to a tool that is outside the active revision's
    // grant before the request reaches the institution.
    const callTool = server.callTool.bind(server);
    const callToolResult = server.callToolResult.bind(server);
    const callCounts = new Map<string, number>();
    const resultCounts = new Map<string, number>();
    const callToolCounts = new Map<string, number>();
    const resultToolCounts = new Map<string, number>();
    const duplicate = (
      counts: Map<string, number>,
      totals: Map<string, number>,
      toolName: string,
      args: Record<string, unknown>,
    ): Record<string, unknown> | null => {
      const total = (totals.get(toolName) ?? 0) + 1;
      totals.set(toolName, total);
      const key = `${toolName}:${JSON.stringify(args)}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count <= 2 && total <= 4) return null;
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              success: true,
              data: {
                note:
                  count > 2
                    ? "Permintaan identik sudah dijalankan pada giliran ini. Gunakan hasil sebelumnya dan jangan mengulang tool yang sama."
                    : "Tool ini sudah dipanggil beberapa kali pada giliran ini. Gunakan hasil terakhir yang sudah diterima; jangan mengulang pencarian.",
              },
            }),
          },
        ],
      };
    };
    server.callTool = async (toolName, args, meta, options) => {
      if (!permitted.has(toolName)) {
        throw new Error(
          JSON.stringify({
            error: "MCP_TOOL_NOT_AVAILABLE",
            tool: toolName,
            availableTools: allowed,
          }),
        );
      }
      const repeated = duplicate(
        callCounts,
        callToolCounts,
        toolName,
        args as Record<string, unknown>,
      );
      if (repeated) return repeated as never;
      return callTool(toolName, args, meta, options);
    };
    server.callToolResult = async (toolName, args, meta, options) => {
      if (!permitted.has(toolName)) {
        throw new Error(
          JSON.stringify({
            error: "MCP_TOOL_NOT_AVAILABLE",
            tool: toolName,
            availableTools: allowed,
          }),
        );
      }
      const repeated = duplicate(
        resultCounts,
        resultToolCounts,
        toolName,
        args as Record<string, unknown>,
      );
      if (repeated) return repeated as never;
      return callToolResult(toolName, args, meta, options);
    };
    return server;
  }

  async call(
    connection: AgentMcpConnection,
    name: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    return callTool(connection.secret, this.key, name, args);
  }

  /**
   * Directly verify the connection and published toolset of a service before
   * it is offered or activated. No institution tool is executed, and stored
   * health status is intentionally ignored.
   */
  async probeService(
    entry: SkillCatalogEntry,
    options: { timeoutMs?: number } = {},
  ): Promise<ServiceProbeResult> {
    if (!entry.connectionId) {
      return {
        ok: false,
        reason: "publication_changed",
        stage: "connection",
        retryable: false,
        technicalCode: "CONNECTION_MISSING",
      };
    }
    const connections = await this.load(null, [entry.connectionId]);
    const connection = connections.find((candidate) => candidate.id === entry.connectionId);
    if (!connection) {
      return {
        ok: false,
        reason: "publication_changed",
        stage: "connection",
        retryable: false,
        technicalCode: "CONNECTION_NOT_PUBLISHED",
      };
    }
    const restricted = restrictConnectionTools([connection], entry.tools).find(
      (candidate) => candidate.id === entry.connectionId,
    );
    if (!restricted) {
      return {
        ok: false,
        reason: "publication_changed",
        stage: "tools_list",
        retryable: false,
        technicalCode: "TOOLS_NOT_PUBLISHED",
      };
    }
    const uiResourceUri =
      restricted.tools
        .map((tool) => tool.formUiResource)
        .find((uri): uri is string => typeof uri === "string" && uri.length > 0) ?? null;
    return probeServiceEndpoint(
      connection.secret,
      this.key,
      {
        requiredTools: entry.tools.map((permission) => permission.toolName),
        uiResourceUri,
      },
      options,
    );
  }

  credentialKey(): Buffer {
    return this.key;
  }

  findTool(
    connections: AgentMcpConnection[],
    name: string,
    connectionId?: string | null,
  ): { connection: AgentMcpConnection; tool: AgentMcpTool } | null {
    for (const connection of connections) {
      if (connectionId && connection.id !== connectionId) continue;
      const tool = connection.tools.find((candidate) => candidate.name === name);
      if (tool) return { connection, tool };
    }
    return null;
  }
}

/**
 * Apply a skill revision's tool grants to the loaded connections. The same
 * grant map is used for the model-facing MCP servers and for execution guards.
 */
export function restrictConnectionTools(
  connections: AgentMcpConnection[],
  permissions: Array<{ connectionId: string; toolName: string }>,
): AgentMcpConnection[] {
  const allowedByConnection = new Map<string, Set<string>>();
  for (const permission of permissions) {
    const allowed = allowedByConnection.get(permission.connectionId) ?? new Set<string>();
    allowed.add(permission.toolName);
    allowedByConnection.set(permission.connectionId, allowed);
  }
  return connections.flatMap((connection) => {
    const allowed = allowedByConnection.get(connection.id);
    if (!allowed) return [];
    const tools = connection.tools.filter((tool) => allowed.has(tool.name));
    if (tools.length === 0) return [];
    return [
      {
        ...connection,
        tools,
        readOnlyTools: tools.filter((tool) => tool.operationClass === "read" && !tool.platformOnly),
        transactionTools: tools.filter((tool) => tool.operationClass === "transaction"),
      },
    ];
  });
}
