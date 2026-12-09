import "server-only";

import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { Database } from "@/lib/supabase/database.types";
import type { OperationAccessPolicy } from "@/lib/runtime/access-policy";
import type { OperationDocumentPolicy, SkillRuntimeMetadata } from "@/lib/agents/types";
import { decryptCredential, credentialKeyFromEnv, fromPostgresBytea } from "@/lib/mcp/crypto";

export type LiveGovAgent = {
  institutionId: string;
  agentId: string;
  agentLockVersion: number;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  accessPolicies: OperationAccessPolicy[];
  documentPolicies: OperationDocumentPolicy[];
  skills: Array<{
    id: string;
    ownerScope?: "platform" | "institution";
    institutionId?: string | null;
    name: string;
    description: string;
    instructions: string;
    /** Immutable package resources; SKILL.md is intentionally omitted. */
    resources?: Array<{
      path: string;
      mimeType: string;
      byteSize: number;
      checksum: string;
      isText: boolean;
    }>;
    compatibility?: string | null;
    sortOrder?: number;
    fields: Array<{
      id: string;
      fieldKey: string;
      label: string;
      fieldType: "text" | "textarea" | "email" | "phone" | "date" | "number" | "select" | "boolean";
      required: boolean;
      sortOrder: number;
      validation: { minLength?: number; maxLength?: number; pattern?: string; options?: string[] };
    }>;
    runtimeMetadata?: SkillRuntimeMetadata;
    packageRevisionId: string;
  }>;
  /** Public manifest only; storage keys are deliberately absent. */
  resourceLocations?: Array<{
    skillId: string;
    revisionId: string;
    path: string;
    mimeType: string;
    byteSize: number;
    checksum: string;
    isText: boolean;
  }>;
  /** Non-enumerable server-only locator map used by read_skill_resource. */
  resourceStorageLocations?: Array<{
    skillId: string;
    revisionId: string;
    path: string;
    mimeType: string;
    byteSize: number;
    checksum: string;
    isText: boolean;
    storageKey: string;
  }>;
  knowledge: Array<{
    sourceId: string;
    revisionId: string;
    documentKey: string;
  }>;
  tools: Array<{
    id: string;
    ownerScope: string;
    institutionId?: string;
    connectionId: string;
    name: string;
    runtimeName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    mutation: boolean;
    requiresConfirmation: boolean;
    accessPolicy: OperationAccessPolicy | null;
    documentPolicies: OperationDocumentPolicy[];
    validationTool?: string | null;
    serviceCode?: string;
    operationRole?: "requirements" | "validation" | "submission" | "status";
    available: boolean;
    unavailableReason: string | null;
  }>;
  mcpEndpoints: Array<{
    connectionId: string;
    url: string;
    headers: Record<string, string>;
  }>;
};

const DOCUMENT_FORMAT_MIME_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  jpeg: ["image/jpeg"],
  jpg: ["image/jpeg"],
  png: ["image/png"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  txt: ["text/plain"],
};

function discoveredDocumentPolicy(
  operation: string,
  capabilityMetadata: unknown,
): OperationDocumentPolicy | null {
  if (
    !capabilityMetadata ||
    typeof capabilityMetadata !== "object" ||
    Array.isArray(capabilityMetadata)
  )
    return null;
  const metadata = capabilityMetadata as Record<string, unknown>;
  const candidate = metadata.attachmentRequirements ?? metadata.documentPolicy;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }

  const documentFields: OperationDocumentPolicy["documentFields"] = [];
  for (const [fieldKey, raw] of Object.entries(candidate as Record<string, unknown>)) {
    if (
      !/^[a-z][a-z0-9_]*$/.test(fieldKey) ||
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw)
    )
      continue;
    const policy = raw as Record<string, unknown>;
    const maximum =
      typeof policy.maxBytes === "number" &&
      Number.isInteger(policy.maxBytes) &&
      policy.maxBytes > 0
        ? Math.min(policy.maxBytes, 20 * 1024 * 1024)
        : 20 * 1024 * 1024;
    const allowedMimeTypes = Array.isArray(policy.format)
      ? [
          ...new Set(
            policy.format.flatMap((format) =>
              typeof format === "string"
                ? (DOCUMENT_FORMAT_MIME_TYPES[format.toLowerCase()] ?? [])
                : [],
            ),
          ),
        ]
      : [];
    if (allowedMimeTypes.length === 0) continue;
    const required = policy.required === true;
    documentFields.push({
      fieldKey,
      label: fieldKey.replaceAll("_", " "),
      required,
      minFiles: required ? 1 : 0,
      maxFiles: 1,
      allowedMimeTypes,
      maxBytesPerFile: maximum,
      maxTotalBytes: maximum,
      uploadMode: "direct",
      adapterPolicyRef: null,
    });
  }
  return documentFields.length > 0 ? { operation, documentFields } : null;
}

function discoveredValidationTool(capabilityMetadata: unknown): string | null {
  if (
    !capabilityMetadata ||
    typeof capabilityMetadata !== "object" ||
    Array.isArray(capabilityMetadata)
  )
    return null;
  const value = (capabilityMetadata as Record<string, unknown>).validationTool;
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,120}$/.test(value) ? value : null;
}

function discoveredOperationCapability(
  capabilityMetadata: unknown,
): Pick<LiveGovAgent["tools"][number], "serviceCode" | "operationRole"> {
  if (
    !capabilityMetadata ||
    typeof capabilityMetadata !== "object" ||
    Array.isArray(capabilityMetadata)
  )
    return {};
  const metadata = capabilityMetadata as Record<string, unknown>;
  const serviceCode =
    typeof metadata.serviceCode === "string" &&
    /^[a-z][a-z0-9_:-]{0,79}$/.test(metadata.serviceCode)
      ? metadata.serviceCode
      : undefined;
  const operationRole =
    metadata.operationRole === "requirements" ||
    metadata.operationRole === "validation" ||
    metadata.operationRole === "submission" ||
    metadata.operationRole === "status"
      ? metadata.operationRole
      : undefined;
  return {
    ...(serviceCode ? { serviceCode } : {}),
    ...(operationRole ? { operationRole } : {}),
  };
}

function hasDefinedValue(record: Record<string, string | undefined>): boolean {
  return Object.values(record).some((entry) => entry !== undefined);
}

function skillRuntimeMetadata(value: unknown): SkillRuntimeMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const metadata = value as Record<string, unknown>;
  const stringValue = (key: string, pattern: RegExp) =>
    typeof metadata[key] === "string" && pattern.test(metadata[key]) ? metadata[key] : undefined;
  const result: SkillRuntimeMetadata = {
    serviceCode: stringValue("serviceCode", /^[a-z][a-z0-9_:-]{0,79}$/),
    requirementsTool: stringValue("requirementsTool", /^[a-zA-Z0-9_.:/-]{1,200}$/),
    validationTool: stringValue("validationTool", /^[a-zA-Z0-9_.:/-]{1,200}$/),
    submissionTool: stringValue("submissionTool", /^[a-zA-Z0-9_.:/-]{1,200}$/),
    statusTool: stringValue("statusTool", /^[a-zA-Z0-9_.:/-]{1,200}$/),
  };
  return hasDefinedValue(result) ? result : undefined;
}

function adminClient() {
  const env = serverEnv();
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

type LooseResult<T> = { data: T; error: { message: string } | null };
type LooseQuery = {
  select(columns: string): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  order(column: string, options: { ascending: boolean }): LooseQuery;
};
type LooseClient = { from(table: string): LooseQuery };

type SkillRow = {
  id: string;
  owner_scope: string;
  institution_id: string | null;
  name: string;
  description: string | null;
  instructions: string | null;
  package_revision_id: string | null;
  runtime_metadata: unknown;
  sort_order?: number;
};
type SkillResourceRow = {
  revision_id: string;
  path: string;
  mime_type: string;
  byte_size: number;
  checksum: string;
  is_text: boolean;
  storage_key: string;
};
type KnowledgeRow = {
  source_id: string;
  revision_id: string;
  document_key: string;
  knowledge_spaces: { owner_scope: string; institution_id: string | null };
};
type InstitutionStatusRow = { id: string; status: string };
type AccessPolicyRow = { tool_id: string; access_policy: unknown };
type DocumentPolicyRow = { tool_id: string; operation: string; document_policy: unknown };
type SkillFieldRow = {
  id: string;
  skill_id: string;
  field_key: string;
  label: string;
  field_type: string;
  is_required: boolean;
  sort_order: number;
  validation: unknown;
};

type SkillFieldType = LiveGovAgent["skills"][number]["fields"][number]["fieldType"];
type ToolConnectionRow = {
  owner_scope: string;
  institution_id: string | null;
  status: string;
  endpoint: string;
  auth_type: string;
  encrypted_credential: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
};
type ToolRow = {
  id: string;
  connection_id: string;
  name: string;
  qualified_name: string;
  description: string;
  input_schema: unknown;
  capability_metadata: unknown;
  is_active: boolean;
  mcp_connections: ToolConnectionRow | null;
};

type RuntimeOwnerFilter =
  { ownerScope: "platform" } | { ownerScope: "institution"; institutionStatus: "active" };

type RuntimeResourceBatch = {
  agent: {
    id: string;
    name: string;
    description: string | null;
    instructions: string | null;
    fallback_message: string | null;
    lock_version: number;
  };
  skills: SkillRow[];
  knowledge: KnowledgeRow[];
  tools: ToolRow[];
};

type SharedRuntimeTables = {
  accessPolicyRows: AccessPolicyRow[];
  documentPolicyRows: DocumentPolicyRow[];
  fieldRows: SkillFieldRow[];
};

function asLoosePromise<T>(query: LooseQuery): Promise<LooseResult<T>> {
  return query as unknown as Promise<LooseResult<T>>;
}

export async function resolveConfiguredLiveGovAgent(): Promise<LiveGovAgent> {
  return loadLiveGovAgent();
}

export async function loadLiveGovAgent(): Promise<LiveGovAgent> {
  const [platformResources, activeInstitutionResources, sharedTables, resourceRows] =
    await Promise.all([
      loadRuntimeResources({ ownerScope: "platform" }),
      loadRuntimeResources({
        ownerScope: "institution",
        institutionStatus: "active",
      }),
      loadSharedRuntimeTables(),
      loadSkillResourceRows(),
    ]);
  return mergeRuntimeResources(
    platformResources,
    activeInstitutionResources,
    sharedTables,
    resourceRows,
  );
}

/** Download a manifest-approved object through the server-only storage client. */
export async function downloadLiveSkillObject(storageKey: string): Promise<Uint8Array> {
  const { data, error } = await adminClient().storage.from("skill-packages").download(storageKey);
  if (error) throw error;
  return new Uint8Array(await data.arrayBuffer());
}

async function loadSkillResourceRows(): Promise<SkillResourceRow[]> {
  const loose = adminClient() as unknown as LooseClient;
  const result = await asLoosePromise<SkillResourceRow[]>(
    loose
      .from("skill_package_files")
      .select("revision_id, path, mime_type, byte_size, checksum, is_text, storage_key"),
  );
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

/**
 * Loads the runtime tables that are not owner-scoped exactly once, so merged
 * per-owner batches never duplicate access policies, document policies, or
 * skill fields.
 */
async function loadSharedRuntimeTables(): Promise<SharedRuntimeTables> {
  const loose = adminClient() as unknown as LooseClient;
  const [accessPoliciesResult, documentPoliciesResult, skillFieldsResult] = await Promise.all([
    asLoosePromise<AccessPolicyRow[]>(
      loose.from("mcp_tool_access_policies").select("tool_id, access_policy"),
    ),
    asLoosePromise<DocumentPolicyRow[]>(
      loose.from("mcp_document_policy_mappings").select("tool_id, operation, document_policy"),
    ),
    asLoosePromise<SkillFieldRow[]>(
      loose
        .from("skill_fields")
        .select("id, skill_id, field_key, label, field_type, is_required, sort_order, validation"),
    ),
  ]);
  return {
    accessPolicyRows: accessPoliciesResult.data,
    documentPolicyRows: documentPoliciesResult.data,
    fieldRows: skillFieldsResult.data,
  };
}

async function loadRuntimeResources(filter: RuntimeOwnerFilter): Promise<RuntimeResourceBatch> {
  const supabase = adminClient();
  const loose = supabase as unknown as LooseClient;

  const agentPromise = supabase
    .from("agents")
    .select("id, name, description, instructions, fallback_message, lock_version")
    .eq("id", GLOBAL_AGENT_ID)
    .single();

  const skillsPromise = asLoosePromise<SkillRow[]>(
    loose
      .from("skills")
      .select(
        "id, owner_scope, institution_id, name, description, instructions, package_revision_id, runtime_metadata, sort_order",
      )
      .eq("agent_id", GLOBAL_AGENT_ID)
      .eq("publication_status", "published")
      .is("archived_at", null)
      .eq("owner_scope", filter.ownerScope)
      .order("sort_order", { ascending: true }),
  );

  const knowledgePromise = asLoosePromise<KnowledgeRow[]>(
    loose
      .from("lightrag_document_mappings")
      .select(
        "source_id, revision_id, document_key, knowledge_spaces!inner(owner_scope, institution_id)",
      )
      .eq("agent_id", GLOBAL_AGENT_ID)
      .eq("state", "serving")
      .eq("knowledge_spaces.owner_scope", filter.ownerScope),
  );

  const toolsPromise = asLoosePromise<ToolRow[]>(
    loose
      .from("mcp_tools")
      .select(
        "id, connection_id, name, qualified_name, description, input_schema, capability_metadata, is_active, mcp_connections!inner(owner_scope,institution_id,status,endpoint,auth_type,encrypted_credential,credential_iv,credential_tag)",
      )
      .eq("is_active", true)
      .eq("mcp_connections.status", "healthy")
      .eq("mcp_connections.owner_scope", filter.ownerScope),
  );

  const institutionsPromise =
    filter.ownerScope === "institution"
      ? asLoosePromise<InstitutionStatusRow[]>(loose.from("institutions").select("id, status"))
      : Promise.resolve<LooseResult<InstitutionStatusRow[]>>({ data: [], error: null });

  const [agentResult, skillsResult, knowledgeResult, toolsResult, institutionsResult] =
    await Promise.all([
      agentPromise,
      skillsPromise,
      knowledgePromise,
      toolsPromise,
      institutionsPromise,
    ]);

  if (agentResult.error) {
    throw new Error("Agent not found");
  }

  const institutionStatus = new Map<string, string>(
    institutionsResult.data.map((row) => [row.id, row.status]),
  );

  let skills = skillsResult.data;
  let knowledgeRows = knowledgeResult.data;
  let toolRows = toolsResult.data;

  if (filter.ownerScope === "institution") {
    skills = skills.filter(
      (skill) => institutionStatus.get(skill.institution_id ?? "") === "active",
    );
    knowledgeRows = knowledgeRows.filter(
      (row) => institutionStatus.get(row.knowledge_spaces.institution_id ?? "") === "active",
    );
    toolRows = toolRows.filter(
      (tool) => institutionStatus.get(tool.mcp_connections?.institution_id ?? "") === "active",
    );
  }

  return {
    agent: agentResult.data,
    skills,
    knowledge: knowledgeRows,
    tools: toolRows,
  };
}

function mergeRuntimeResources(
  platformResources: RuntimeResourceBatch,
  activeInstitutionResources: RuntimeResourceBatch,
  sharedTables: SharedRuntimeTables,
  resourceRows: SkillResourceRow[] = [],
): LiveGovAgent {
  const agent = platformResources.agent;
  const skills = [...platformResources.skills, ...activeInstitutionResources.skills];
  const knowledgeRows = [...platformResources.knowledge, ...activeInstitutionResources.knowledge];
  const toolRows = [...platformResources.tools, ...activeInstitutionResources.tools];
  const accessPolicyRows = sharedTables.accessPolicyRows;
  const documentPolicyRows = sharedTables.documentPolicyRows;
  const fieldRows = sharedTables.fieldRows;

  const accessPolicyByTool = new Map<string, OperationAccessPolicy>();
  for (const row of accessPolicyRows) {
    accessPolicyByTool.set(row.tool_id, row.access_policy as OperationAccessPolicy);
  }

  const documentPoliciesByTool = new Map<string, OperationDocumentPolicy[]>();
  for (const row of documentPolicyRows) {
    const existing = documentPoliciesByTool.get(row.tool_id) ?? [];
    existing.push(row.document_policy as OperationDocumentPolicy);
    documentPoliciesByTool.set(row.tool_id, existing);
  }

  const fieldsBySkill = new Map<string, LiveGovAgent["skills"][0]["fields"]>();
  for (const row of fieldRows) {
    const existing = fieldsBySkill.get(row.skill_id) ?? [];
    existing.push({
      id: row.id,
      fieldKey: row.field_key,
      label: row.label,
      fieldType: row.field_type as SkillFieldType,
      required: row.is_required,
      sortOrder: row.sort_order,
      validation: row.validation as Record<string, unknown>,
    });
    fieldsBySkill.set(row.skill_id, existing);
  }

  const resourceRowsByRevision = new Map<string, SkillResourceRow[]>();
  for (const row of resourceRows) {
    const existing = resourceRowsByRevision.get(row.revision_id) ?? [];
    existing.push(row);
    resourceRowsByRevision.set(row.revision_id, existing);
  }
  const resourceLocations: NonNullable<LiveGovAgent["resourceLocations"]> = [];
  const resourceStorageLocations: NonNullable<LiveGovAgent["resourceStorageLocations"]> = [];

  const discoveredTools: LiveGovAgent["tools"] = toolRows.flatMap((t) => {
    const connection = t.mcp_connections;
    if (!connection) return [];
    const annotations =
      t.capability_metadata &&
      typeof t.capability_metadata === "object" &&
      !Array.isArray(t.capability_metadata) &&
      "annotations" in t.capability_metadata &&
      t.capability_metadata.annotations &&
      typeof t.capability_metadata.annotations === "object" &&
      !Array.isArray(t.capability_metadata.annotations)
        ? (t.capability_metadata.annotations as Record<string, unknown>)
        : {};
    // Unknown effects default to mutation. Only an explicit read-only
    // annotation may run without the confirmation boundary.
    const mutation = annotations.readOnlyHint !== true;
    const connectionHealthy = t.mcp_connections?.status === "healthy";
    const capability = discoveredOperationCapability(t.capability_metadata);

    const storedDocumentPolicies = documentPoliciesByTool.get(t.id) ?? [];
    const discoveredPolicy = discoveredDocumentPolicy(t.qualified_name, t.capability_metadata);
    return {
      id: t.id,
      ownerScope: connection.owner_scope,
      institutionId: connection.institution_id ?? undefined,
      connectionId: t.connection_id,
      name: t.name,
      runtimeName: t.qualified_name,
      description: t.description,
      inputSchema: t.input_schema as Record<string, unknown>,
      mutation,
      requiresConfirmation: mutation,
      accessPolicy: accessPolicyByTool.get(t.id) ?? null,
      documentPolicies:
        storedDocumentPolicies.length > 0
          ? storedDocumentPolicies
          : discoveredPolicy
            ? [discoveredPolicy]
            : [],
      validationTool: mutation ? discoveredValidationTool(t.capability_metadata) : null,
      ...capability,
      available: t.is_active && connectionHealthy,
      unavailableReason: !t.is_active
        ? "Tool is inactive"
        : connectionHealthy
          ? null
          : "MCP connection is not healthy",
    };
  });

  const tools: LiveGovAgent["tools"] = discoveredTools;

  const endpointByConnection = new Map<string, { url: string; headers: Record<string, string> }>();
  for (const t of toolRows) {
    const conn = t.mcp_connections;
    if (!conn || endpointByConnection.has(t.connection_id)) continue;
    let headers: Record<string, string> = {};
    if (
      conn.auth_type === "bearer_token" &&
      conn.encrypted_credential &&
      conn.credential_iv &&
      conn.credential_tag
    ) {
      try {
        const bearer = decryptCredential(
          {
            ciphertext: fromPostgresBytea(conn.encrypted_credential),
            iv: fromPostgresBytea(conn.credential_iv),
            tag: fromPostgresBytea(conn.credential_tag),
          },
          credentialKeyFromEnv(),
        );
        headers = { authorization: `Bearer ${bearer}` };
      } catch {
        // Cannot decrypt; leave headers empty
      }
    }
    endpointByConnection.set(t.connection_id, { url: conn.endpoint, headers });
  }

  const live: LiveGovAgent = {
    institutionId: GLOBAL_AGENT_ID,
    agentId: agent.id,
    agentLockVersion: agent.lock_version,
    name: agent.name,
    description: agent.description ?? "",
    instructions: agent.instructions ?? "",
    fallbackMessage: agent.fallback_message ?? "",
    accessPolicies: tools.flatMap((tool) => (tool.accessPolicy ? [tool.accessPolicy] : [])),
    documentPolicies: tools.flatMap((tool) => tool.documentPolicies),
    skills: skills.map((s, index) => {
      const revisionId = s.package_revision_id ?? "";
      const rows = resourceRowsByRevision.get(revisionId) ?? [];
      const resources = rows
        .filter((row) => row.path !== "SKILL.md")
        .map((row) => {
          const resource = {
            path: row.path,
            mimeType: row.mime_type,
            byteSize: row.byte_size,
            checksum: row.checksum,
            isText: row.is_text,
          };
          resourceLocations.push({ skillId: s.id, revisionId, ...resource });
          resourceStorageLocations.push({
            skillId: s.id,
            revisionId,
            ...resource,
            storageKey: row.storage_key,
          });
          return resource;
        })
        .sort((left, right) => left.path.localeCompare(right.path));
      const runtimeRecord =
        s.runtime_metadata &&
        typeof s.runtime_metadata === "object" &&
        !Array.isArray(s.runtime_metadata)
          ? (s.runtime_metadata as Record<string, unknown>)
          : null;
      return {
        id: s.id,
        ownerScope: s.owner_scope === "platform" ? "platform" : "institution",
        institutionId: s.institution_id,
        name: s.name,
        description: s.description ?? "",
        instructions: s.instructions ?? "",
        resources,
        compatibility:
          typeof runtimeRecord?.compatibility === "string" ? runtimeRecord.compatibility : null,
        sortOrder: typeof s.sort_order === "number" ? s.sort_order : index,
        fields: fieldsBySkill.get(s.id) ?? [],
        runtimeMetadata: skillRuntimeMetadata(s.runtime_metadata),
        packageRevisionId: revisionId,
      };
    }),
    resourceLocations,
    knowledge: knowledgeRows.map((k) => ({
      sourceId: k.source_id,
      revisionId: k.revision_id,
      documentKey: k.document_key,
    })),
    tools,
    mcpEndpoints: [...endpointByConnection.entries()].map(([connectionId, ep]) => ({
      connectionId,
      url: ep.url,
      headers: ep.headers,
    })),
  };
  Object.defineProperty(live, "resourceStorageLocations", {
    value: resourceStorageLocations,
    enumerable: false,
    writable: false,
  });
  return live;
}
