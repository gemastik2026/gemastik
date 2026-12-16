import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createHash } from "node:crypto";
import { z } from "zod";
import { mcpEndpointOptions, prepareMcpEndpoint, type DnsLookup } from "./mcp.endpoint";
import { decryptCredential } from "./mcp.crypto";
import { META_OPERATION_CLASS, type OperationClass } from "../conversations/agent/service-contract";

export type McpConnectionSecret = {
  id: string;
  endpoint: string;
  referenceAdapter: boolean;
  authType: "none" | "bearer_token";
  encryptedCredential: Buffer | null;
  credentialIv: Buffer | null;
  credentialTag: Buffer | null;
};

export type DiscoveredTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capabilityMetadata?: Record<string, unknown>;
  operationClass?: OperationClass;
};

export type DiscoveredSkillResource = {
  uri: string;
  path: string;
  mimeType: string;
  byteSize: number;
  content: string;
};

export type DiscoveredSkill = {
  uri: string;
  name: string;
  description: string;
  digest: string;
  instructions: string;
  /** Public operational facts separated from internal instructions and tool grants. */
  publicMetadata: Record<string, unknown>;
  resources: DiscoveredSkillResource[];
};

export type McpHealth = {
  status: "healthy" | "unhealthy";
  checkedAt: string;
  toolCount?: number;
  latencyMs?: number;
  code?: string;
};

export type DiscoveryResult = {
  tools: DiscoveredTool[];
  skills: DiscoveredSkill[];
  protocolRevision: string | null;
  serverCapabilities: Record<string, unknown>;
  serverInfo: { name: string; version: string } | null;
  health: McpHealth;
};

const HEALTH_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
const MAX_SKILLS = 50;

export type ServiceProbeStage = "connection" | "tools_list" | "resources_list" | "resource_read";

export type ServiceProbeReason =
  "network" | "timeout" | "permission" | "publication_changed" | "invalid_resource";

export type ServiceProbeFailure = {
  reason: ServiceProbeReason;
  stage: ServiceProbeStage;
  retryable: boolean;
  technicalCode: string;
};

export type ServiceProbeResult = { ok: true } | ({ ok: false } & ServiceProbeFailure);

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "MCP_DNS_TIMEOUT",
]);

const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_SOCKET",
  "MCP_DNS",
  "ABORT_ERR",
]);

function errorChain(error: unknown): Array<Record<string, unknown>> {
  const chain: Array<Record<string, unknown>> = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    if (typeof current !== "object") break;
    const entry = current as Record<string, unknown>;
    if (chain.includes(entry)) break;
    chain.push(entry);
    current = entry.cause;
  }
  return chain;
}

function stringField(entry: Record<string, unknown>, key: string): string | null {
  const value = entry[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberField(entry: Record<string, unknown>, key: string): number | null {
  const value = entry[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Classify a direct MCP probe failure using only stable codes and statuses.
 * Never return provider messages or endpoints to the model: those can contain
 * internal hostnames and are kept out of the citizen-facing flow.
 */
export function classifyServiceProbeError(
  error: unknown,
  stage: ServiceProbeStage,
): ServiceProbeFailure {
  const chain = errorChain(error);
  const codes = chain.flatMap((entry) => {
    const code = stringField(entry, "code");
    const name = stringField(entry, "name");
    const message = stringField(entry, "message");
    return [code, name, message].filter((value): value is string => value !== null);
  });
  const technicalCode =
    chain.map((entry) => stringField(entry, "code")).find((value) => value !== null) ??
    (error instanceof Error && error.name ? error.name : "UNKNOWN");

  if (
    chain.some((entry) => {
      const status = numberField(entry, "status") ?? numberField(entry, "statusCode");
      return status === 401 || status === 403;
    }) ||
    codes.some(
      (code) =>
        code === "CLIENT_HTTP_AUTHENTICATION" ||
        code === "MCP_AUTHENTICATION_FAILED" ||
        code === "MCP_UNAUTHORIZED" ||
        code === "MCP_FORBIDDEN",
    )
  ) {
    return { reason: "permission", stage, retryable: false, technicalCode };
  }

  if (
    codes.some(
      (code) =>
        TIMEOUT_CODES.has(code.toUpperCase()) ||
        /timeout/i.test(code) ||
        /timed out/i.test(code) ||
        /aborted/i.test(code),
    ) ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
  ) {
    return { reason: "timeout", stage, retryable: true, technicalCode };
  }

  if (codes.some((code) => NETWORK_CODES.has(code.toUpperCase()) || /fetch failed/i.test(code))) {
    return { reason: "network", stage, retryable: true, technicalCode };
  }

  // A syntactically valid endpoint that rejects the request, or a tool list
  // that no longer contains the published toolset, is a publication change.
  if (stage === "connection" || stage === "tools_list" || stage === "resources_list") {
    return { reason: "publication_changed", stage, retryable: false, technicalCode };
  }
  return { reason: "invalid_resource", stage, retryable: false, technicalCode };
}

/**
 * Probe an institution MCP connection without running any tool call. The
 * probe verifies the published toolset through tools/list and, for form
 * services, that the published UI resource can be listed and read.
 */
export async function probeServiceEndpoint(
  connection: McpConnectionSecret,
  key: Buffer,
  input: { requiredTools: string[]; uiResourceUri: string | null },
  options: { timeoutMs?: number; dnsLookup?: DnsLookup } = {},
): Promise<ServiceProbeResult> {
  const timeout = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
  let stage: ServiceProbeStage = "connection";
  let prepared: Awaited<ReturnType<typeof prepareMcpEndpoint>> | null = null;
  let client: Client | null = null;
  let transport: StreamableHTTPClientTransport | null = null;
  try {
    prepared = await prepareMcpEndpoint(connection.endpoint, {
      ...mcpEndpointOptions(connection.referenceAdapter, timeout),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });
    const bearer =
      connection.authType === "bearer_token" &&
      connection.encryptedCredential &&
      connection.credentialIv &&
      connection.credentialTag
        ? decryptCredential(
            {
              ciphertext: connection.encryptedCredential,
              iv: connection.credentialIv,
              tag: connection.credentialTag,
            },
            key,
          )
        : undefined;
    transport = new StreamableHTTPClientTransport(prepared.endpoint, {
      fetch: prepared.fetch,
      requestInit: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
    client = new Client(
      { name: "govagent-platform-api-probe", version: "0.1.0" },
      { versionNegotiation: { mode: "auto" } },
    );
    await client.connect(transport, { timeout });

    stage = "tools_list";
    const listed = await client.listTools();
    const available = new Set(listed.tools.map((tool) => tool.name));
    for (const required of input.requiredTools) {
      if (!available.has(required)) {
        return {
          ok: false,
          reason: "publication_changed",
          stage: "tools_list",
          retryable: false,
          technicalCode: "TOOL_NOT_PUBLISHED",
        };
      }
    }

    if (input.uiResourceUri) {
      if (!input.uiResourceUri.startsWith("ui://") || input.uiResourceUri.length > 2_048) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resources_list",
          retryable: false,
          technicalCode: "RESOURCE_URI_INVALID",
        };
      }
      stage = "resources_list";
      const resources = await client.listResources();
      if (!resources.resources.some((resource) => resource.uri === input.uiResourceUri)) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resources_list",
          retryable: false,
          technicalCode: "RESOURCE_NOT_LISTED",
        };
      }
      stage = "resource_read";
      const read = await client.readResource({ uri: input.uiResourceUri });
      const content = read.contents.find(
        (entry): entry is { uri: string; text: string; mimeType?: string } =>
          "text" in entry && typeof entry.text === "string",
      );
      if (!content) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resource_read",
          retryable: false,
          technicalCode: "RESOURCE_MISSING",
        };
      }
      if (content.text.trim().length === 0) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resource_read",
          retryable: false,
          technicalCode: "RESOURCE_EMPTY",
        };
      }
      if (content.mimeType && !content.mimeType.toLowerCase().includes("html")) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resource_read",
          retryable: false,
          technicalCode: "RESOURCE_TYPE_INVALID",
        };
      }
      if (Buffer.byteLength(content.text, "utf8") > 512 * 1024) {
        return {
          ok: false,
          reason: "invalid_resource",
          stage: "resource_read",
          retryable: false,
          technicalCode: "RESOURCE_TOO_LARGE",
        };
      }
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, ...classifyServiceProbeError(error, stage) };
  } finally {
    await client?.close().catch(() => undefined);
    await prepared?.close().catch(() => undefined);
  }
}

const skillListSchema = z.object({
  skills: z
    .array(
      z.looseObject({
        uri: z.string().min(1),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        digest: z.string().optional(),
        publicMetadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
  nextCursor: z.string().optional(),
});

const skillGetSchema = z.looseObject({
  skill: z.looseObject({
    uri: z.string().min(1),
    name: z.string().min(1).optional(),
    description: z.string().optional(),
    digest: z.string().optional(),
    instructions: z.string().optional(),
    content: z.string().optional(),
    publicMetadata: z.record(z.string(), z.unknown()).optional(),
    resources: z
      .array(
        z.looseObject({
          uri: z.string().min(1),
          path: z.string().optional(),
          mimeType: z.string().optional(),
          byteSize: z.number().optional(),
          content: z.string().optional(),
        }),
      )
      .optional(),
  }),
});

async function withClient<T>(
  connection: McpConnectionSecret,
  key: Buffer,
  timeout: number,
  work: (client: Client, transport: StreamableHTTPClientTransport) => Promise<T>,
): Promise<T> {
  const prepared = await prepareMcpEndpoint(
    connection.endpoint,
    mcpEndpointOptions(connection.referenceAdapter, timeout),
  );
  const bearer =
    connection.authType === "bearer_token" &&
    connection.encryptedCredential &&
    connection.credentialIv &&
    connection.credentialTag
      ? decryptCredential(
          {
            ciphertext: connection.encryptedCredential,
            iv: connection.credentialIv,
            tag: connection.credentialTag,
          },
          key,
        )
      : undefined;
  const transport = new StreamableHTTPClientTransport(prepared.endpoint, {
    fetch: prepared.fetch,
    requestInit: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  const client = new Client(
    { name: "govagent-platform-api", version: "0.1.0" },
    // Negotiate the 2026-07-28 revision when the institution server offers it.
    { versionNegotiation: { mode: "auto" } },
  );
  try {
    await client.connect(transport, { timeout });
    return await work(client, transport);
  } finally {
    await client.close().catch(() => undefined);
    await prepared.close().catch(() => undefined);
  }
}

function documentPolicyFromSchema(inputSchema: Record<string, unknown>): Record<string, unknown> {
  const properties =
    typeof inputSchema.properties === "object" && inputSchema.properties
      ? inputSchema.properties
      : {};
  const policy: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(properties)) {
    if (!raw || typeof raw !== "object") continue;
    const file = (raw as Record<string, unknown>)["x-mcp-file"];
    if (!file || typeof file !== "object") continue;
    const descriptor = file as Record<string, unknown>;
    policy[key] = {
      required: Array.isArray(inputSchema.required)
        ? (inputSchema.required as unknown[]).includes(key)
        : false,
      format: Array.isArray(descriptor.accept)
        ? descriptor.accept.filter((item): item is string => typeof item === "string")
        : [],
      maxBytes:
        typeof descriptor.maxBytes === "number" && descriptor.maxBytes > 0
          ? descriptor.maxBytes
          : 5 * 1024 * 1024,
    };
  }
  return policy;
}

function metadataWithOperationClass(input: {
  name: string;
  metadata: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}): Record<string, unknown> {
  const metadata = { ...input.metadata };
  if (!metadata["gov.gemastik/documentPolicy"]) {
    const derived = documentPolicyFromSchema(input.inputSchema);
    if (Object.keys(derived).length > 0) {
      metadata["gov.gemastik/documentPolicy"] = derived;
    }
  }
  // Never infer the operation class from the tool name or MCP annotations.
  // Missing/unknown values stay `unknown` and are rejected by publication and
  // runtime validation.
  const declared = metadata[META_OPERATION_CLASS];
  metadata[META_OPERATION_CLASS] =
    declared === "read" || declared === "draft" || declared === "transaction"
      ? declared
      : "unknown";
  return metadata;
}

function resourceText(contents: Array<{ uri?: string; mimeType?: string; text?: string }>): string {
  return contents.map((entry) => entry.text ?? "").join("");
}

async function discoverSkills(client: Client): Promise<DiscoveredSkill[]> {
  const skills: DiscoveredSkill[] = [];
  type SkillListPage = {
    skills: Array<{
      uri: string;
      name?: string;
      description?: string;
      digest?: string;
      publicMetadata?: Record<string, unknown>;
    }>;
    nextCursor?: string;
  };
  type SkillDetail = {
    skill: {
      uri: string;
      name?: string;
      description?: string;
      digest?: string;
      instructions?: string;
      content?: string;
      publicMetadata?: Record<string, unknown>;
      resources?: Array<{
        uri: string;
        path?: string;
        mimeType?: string;
        byteSize?: number;
        content?: string;
      }>;
    };
  };
  const request = client.request.bind(client) as unknown as (
    request: unknown,
    schema: unknown,
  ) => Promise<unknown>;
  try {
    let cursor: string | undefined;
    do {
      const page = (await request(
        { method: "skills/list", params: cursor ? { cursor } : {} },
        skillListSchema,
      )) as SkillListPage;
      for (const entry of page.skills) {
        const uri = entry.uri;
        if (!uri || skills.some((skill) => skill.uri === uri)) continue;
        const detail = (await request(
          { method: "skills/get", params: { uri } },
          skillGetSchema,
        ).catch(() => null)) as SkillDetail | null;
        const skill = detail?.skill;
        const instructions =
          skill?.instructions ?? skill?.content ?? (await readSkillText(client, uri));
        if (!instructions) continue;
        const declaredDigest = skill?.digest ?? entry.digest ?? "";
        if (declaredDigest) {
          const actual = createHash("sha256").update(instructions).digest("hex");
          // A catalog entry whose instructions do not match its manifest digest
          // is not loaded into the model context.
          if (actual !== declaredDigest) continue;
        }
        skills.push({
          uri,
          name: skill?.name ?? entry.name ?? uri.split("/").at(-2) ?? uri,
          description: skill?.description ?? entry.description ?? "",
          digest: skill?.digest ?? entry.digest ?? "",
          instructions,
          publicMetadata: {
            ...(entry.publicMetadata ?? {}),
            ...(skill?.publicMetadata ?? {}),
          },
          resources: (skill?.resources ?? []).flatMap((resource) => {
            if (typeof resource.content !== "string") return [];
            return [
              {
                uri: resource.uri,
                path: resource.path ?? resource.uri,
                mimeType: resource.mimeType ?? "text/markdown",
                byteSize: resource.byteSize ?? Buffer.byteLength(resource.content, "utf8"),
                content: resource.content,
              },
            ];
          }),
        });
        if (skills.length >= MAX_SKILLS) break;
      }
      cursor = page.nextCursor;
    } while (cursor && skills.length < MAX_SKILLS);
    return skills;
  } catch {
    // The 2026 skills extension is not available in every SDK revision. Fall
    // back to MCP resources so older servers can still publish SKILL.md.
    if (skills.length > 0) return skills;
  }

  try {
    const listed = await client.listResources();
    for (const resource of listed.resources) {
      if (!resource.uri || skills.some((skill) => skill.uri === resource.uri)) continue;
      if (!resource.mimeType?.includes("markdown")) continue;
      const contents = await client.readResource({ uri: resource.uri });
      const text = resourceText(contents.contents);
      if (!text) continue;
      skills.push({
        uri: resource.uri,
        name: resource.name || resource.uri,
        description: resource.description ?? "",
        digest: "",
        instructions: text,
        publicMetadata: {},
        resources: [],
      });
      if (skills.length >= MAX_SKILLS) break;
    }
  } catch {
    // Resources are optional. A server without skills simply contributes no
    // catalog entries and keeps the compatibility path.
  }
  return skills;
}

async function readSkillText(client: Client, uri: string): Promise<string> {
  try {
    const contents = await client.readResource({ uri });
    return resourceText(contents.contents);
  } catch {
    return "";
  }
}

export async function discoverConnection(
  connection: McpConnectionSecret,
  key: Buffer,
): Promise<DiscoveryResult> {
  const startedAt = Date.now();
  const tools: DiscoveredTool[] = [];
  let protocolRevision: string | null = null;
  let serverCapabilities: Record<string, unknown> = {};
  let serverInfo: { name: string; version: string } | null = null;
  let skills: DiscoveredSkill[] = [];
  await withClient(connection, key, HEALTH_TIMEOUT_MS, async (client, transport) => {
    // The pinned SDK negotiates up to 2025-11-25. Newer revisions are treated
    // as forward-compatible: capability flags decide whether skills, file
    // transfer, and elicitation are available, while the host gate remains the
    // only path to a transaction.
    protocolRevision = transport.protocolVersion ?? null;
    serverCapabilities = client.getServerCapabilities() ?? {};
    const version = client.getServerVersion();
    serverInfo = version ? { name: version.name, version: version.version } : null;
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      for (const tool of page.tools) {
        const rawMetadata = tool._meta && typeof tool._meta === "object" ? tool._meta : {};
        const inputSchema = typeof tool.inputSchema === "object" ? tool.inputSchema : {};
        const metadata = metadataWithOperationClass({
          name: tool.name,
          metadata: rawMetadata,
          inputSchema: inputSchema,
        });
        tools.push({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: inputSchema,
          capabilityMetadata: metadata,
          operationClass: metadata["gov.gemastik/operationClass"] as OperationClass,
        });
        if (tools.length >= 100) break;
      }
      cursor = page.nextCursor;
    } while (cursor && tools.length < 100);
    skills = await discoverSkills(client);
  });
  return {
    tools,
    skills,
    protocolRevision,
    serverCapabilities,
    serverInfo,
    health: {
      status: "healthy",
      checkedAt: new Date().toISOString(),
      toolCount: tools.length,
      latencyMs: Date.now() - startedAt,
    },
  };
}

export async function discoverTools(
  connection: McpConnectionSecret,
  key: Buffer,
): Promise<{ tools: DiscoveredTool[]; health: McpHealth }> {
  const result = await discoverConnection(connection, key);
  return { tools: result.tools, health: result.health };
}

export async function checkConnection(
  connection: McpConnectionSecret,
  key: Buffer,
): Promise<McpHealth> {
  const startedAt = Date.now();
  try {
    const toolCount = await withClient(
      connection,
      key,
      HEALTH_TIMEOUT_MS,
      async (client) => (await client.listTools()).tools.length,
    );
    return {
      status: "healthy",
      checkedAt: new Date().toISOString(),
      toolCount,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      status: "unhealthy",
      checkedAt: new Date().toISOString(),
      code: (error as { code?: string }).code ?? "MCP_UNAVAILABLE",
      latencyMs: Date.now() - startedAt,
    };
  }
}

export async function callTool(
  connection: McpConnectionSecret,
  key: Buffer,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return withClient(connection, key, CALL_TIMEOUT_MS, async (client) =>
    client.callTool({ name, arguments: args }),
  );
}

/**
 * Read a UI resource from the institution MCP server. Only `ui://` resources
 * are accepted, and the caller decides whether the active service published
 * this URI. Returned HTML is served in a sandboxed iframe; it never executes
 * on the platform origin.
 */
export async function readUiResource(
  connection: McpConnectionSecret,
  key: Buffer,
  uri: string,
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  if (!uri.startsWith("ui://") || uri.length > 2_048) return null;
  return withClient(connection, key, CALL_TIMEOUT_MS, async (client) => {
    const result = await client.readResource({ uri });
    const content = result.contents.find(
      (entry): entry is { uri: string; text: string; mimeType?: string } =>
        "text" in entry && typeof entry.text === "string" && entry.text.length > 0,
    );
    if (!content) return null;
    return {
      uri,
      mimeType: content.mimeType ?? "text/html",
      text: content.text,
    };
  });
}
