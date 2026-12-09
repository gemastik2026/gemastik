import { describe, expect, it, vi } from "vitest";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  client: null as Record<string, unknown> | null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => mocks.client),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
  }),
}));

const GLOBAL_AGENT = "00000000-0000-4000-8000-000000000001";
const platformSkillId = "00000000-0000-4000-8000-000000000021";
const activeInstitutionId = "00000000-0000-4000-8000-000000000031";
const inactiveInstitutionId = "00000000-0000-4000-8000-000000000032";
const activeInstitutionSkillId = "00000000-0000-4000-8000-000000000041";
const inactiveInstitutionSkillId = "00000000-0000-4000-8000-000000000042";

type Thenable = {
  then: (onfulfilled?: (value: unknown) => unknown) => Promise<unknown>;
};

function queryStub() {
  const q = {
    select: vi.fn((_columns: string) => q),
    eq: vi.fn((_column: string, _value: unknown) => q),
    is: vi.fn((_column: string, _value: null) => q),
    order: vi.fn((_column: string, _options?: { ascending: boolean }) => q),
    single: vi.fn(),
  };
  return q;
}

type QueryBuilder = ReturnType<typeof queryStub>;
type QueryListBuilder = QueryBuilder & Thenable;

function listBuilder(data: unknown[]): QueryListBuilder {
  const q = queryStub() as QueryListBuilder;
  q.then = (onfulfilled?: (value: unknown) => unknown) =>
    Promise.resolve({ data, error: null }).then(onfulfilled);
  return q;
}

function emptyBuilder(): QueryListBuilder {
  return listBuilder([]);
}

function agentBuilder() {
  const q = queryStub();
  q.single.mockResolvedValue({
    data: {
      id: GLOBAL_AGENT,
      name: "Agent Pelayanan Publik",
      description: "",
      instructions: "",
      fallback_message: "",
      lock_version: 1,
    },
    error: null,
  });
  return q;
}

function skillRow(
  id: string,
  ownerScope: "platform" | "institution",
  institutionId: string | null,
  runtimeMetadata?: unknown,
) {
  return {
    id,
    owner_scope: ownerScope,
    institution_id: institutionId,
    name: `Skill ${id}`,
    description: "",
    instructions: "",
    package_revision_id: `revision-${id}`,
    runtime_metadata: runtimeMetadata,
  };
}

function toolRow(id: string, ownerScope: string, institutionId: string | null, status = "healthy") {
  return {
    id,
    connection_id: `connection-${id}`,
    name: `Tool ${id}`,
    qualified_name: `qualified/${id}`,
    description: "",
    input_schema: { type: "object", properties: {} },
    capability_metadata: { annotations: { readOnlyHint: true } },
    is_active: true,
    mcp_connections: {
      owner_scope: ownerScope,
      institution_id: institutionId,
      status,
      endpoint: `https://mcp-${id}.test/mcp`,
      auth_type: "none",
      encrypted_credential: null,
      credential_iv: null,
      credential_tag: null,
    },
  };
}

function knowledgeRow(documentKey: string, ownerScope: string, institutionId: string | null) {
  return {
    source_id: `source-${documentKey}`,
    revision_id: `revision-${documentKey}`,
    document_key: documentKey,
    knowledge_spaces: { owner_scope: ownerScope, institution_id: institutionId },
  };
}

/**
 * Emulates the loader's `mcp_connections.status = healthy` SQL filter so the
 * fixture can include an unhealthy-connection tool and prove that only its own
 * tools leave the runtime.
 */
function healthyToolsBuilder(rows: unknown[]) {
  return listBuilder(
    rows.filter(
      (row) =>
        (row as { mcp_connections: { status: string } }).mcp_connections.status === "healthy",
    ),
  );
}

/**
 * Routes each `from(table)` call to a deterministic builder. Tables mapped to
 * an array return one builder per call in order (platform batch first, then
 * the active-institution batch), so the loader's two scope loads read their
 * own owner-scoped fixtures.
 */
function install(tables: Record<string, unknown>) {
  const counters = new Map<string, number>();
  const from = vi.fn((table: string) => {
    const value = tables[table];
    if (Array.isArray(value)) {
      const index = counters.get(table) ?? 0;
      counters.set(table, index + 1);
      return value[index] ?? value[value.length - 1];
    }
    return value ?? emptyBuilder();
  });
  mocks.client = { from };
  return { from };
}

function baseTables(overrides: Record<string, unknown> = {}) {
  return {
    agents: agentBuilder(),
    skills: [emptyBuilder(), emptyBuilder()],
    institutions: emptyBuilder(),
    lightrag_document_mappings: [emptyBuilder(), emptyBuilder()],
    mcp_tools: [emptyBuilder(), emptyBuilder()],
    mcp_tool_access_policies: emptyBuilder(),
    mcp_document_policy_mappings: emptyBuilder(),
    skill_fields: emptyBuilder(),
    ...overrides,
  };
}

describe("loadLiveGovAgent", () => {
  it("throws when zero agent rows returned", async () => {
    const q = queryStub();
    mocks.client = { from: vi.fn(() => q) };
    q.single.mockRejectedValue(new Error("not found"));
    await expect(loadLiveGovAgent()).rejects.toThrow("not found");
  });

  it("aggregates platform and active-institution skills and excludes inactive-institution skills", async () => {
    install(
      baseTables({
        skills: [
          listBuilder([skillRow(platformSkillId, "platform", null)]),
          listBuilder([
            skillRow(activeInstitutionSkillId, "institution", activeInstitutionId),
            skillRow(inactiveInstitutionSkillId, "institution", inactiveInstitutionId),
          ]),
        ],
        institutions: listBuilder([
          { id: activeInstitutionId, status: "active" },
          { id: inactiveInstitutionId, status: "inactive" },
        ]),
      }),
    );

    const agent = await loadLiveGovAgent();

    expect(agent.skills.map((skill) => skill.id)).toEqual([
      platformSkillId,
      activeInstitutionSkillId,
    ]);
    expect(agent.skills).not.toContainEqual(
      expect.objectContaining({ id: inactiveInstitutionSkillId }),
    );
  });

  it("restores an institution's resources when it is reactivated", async () => {
    install(
      baseTables({
        skills: [
          listBuilder([skillRow(platformSkillId, "platform", null)]),
          listBuilder([
            skillRow(activeInstitutionSkillId, "institution", activeInstitutionId),
            skillRow(inactiveInstitutionSkillId, "institution", inactiveInstitutionId),
          ]),
        ],
        institutions: listBuilder([
          { id: activeInstitutionId, status: "active" },
          { id: inactiveInstitutionId, status: "active" },
        ]),
      }),
    );

    const agent = await loadLiveGovAgent();

    expect(agent.skills.map((skill) => skill.id)).toEqual([
      platformSkillId,
      activeInstitutionSkillId,
      inactiveInstitutionSkillId,
    ]);
  });

  it("queries owner scope per batch and excludes inactive institutions by status", async () => {
    const platformSkillsQ = listBuilder([skillRow(platformSkillId, "platform", null)]);
    const institutionSkillsQ = listBuilder([
      skillRow(activeInstitutionSkillId, "institution", activeInstitutionId),
    ]);
    const institutionsQ = listBuilder([{ id: activeInstitutionId, status: "active" }]);
    install(
      baseTables({
        skills: [platformSkillsQ, institutionSkillsQ],
        institutions: institutionsQ,
      }),
    );

    await loadLiveGovAgent();

    expect(platformSkillsQ.eq).toHaveBeenCalledWith("owner_scope", "platform");
    expect(institutionSkillsQ.eq).toHaveBeenCalledWith("owner_scope", "institution");
    expect(institutionsQ.select).toHaveBeenCalledWith("id, status");
  });

  it("loads tools only from healthy connections of eligible owners", async () => {
    install(
      baseTables({
        institutions: listBuilder([
          { id: activeInstitutionId, status: "active" },
          { id: inactiveInstitutionId, status: "inactive" },
        ]),
        mcp_tools: [
          healthyToolsBuilder([toolRow("tool-platform", "platform", null)]),
          healthyToolsBuilder([
            toolRow("tool-active", "institution", activeInstitutionId),
            toolRow("tool-inactive", "institution", inactiveInstitutionId),
            toolRow("tool-unhealthy", "institution", activeInstitutionId, "unhealthy"),
          ]),
        ],
      }),
    );

    const agent = await loadLiveGovAgent();

    expect(agent.tools.map((tool) => tool.runtimeName)).toEqual([
      "qualified/tool-platform",
      "qualified/tool-active",
    ]);
    expect(agent.tools.every((tool) => tool.available)).toBe(true);
  });

  it("uses an explicitly declared validator instead of inferring one from the name", async () => {
    const validator = toolRow("validate-information", "institution", activeInstitutionId);
    validator.name = "ppid.validate_information_request";
    validator.qualified_name = "ppid/ppid.validate_information_request";

    const mutation = toolRow("create-information", "institution", activeInstitutionId);
    mutation.name = "ppid.create_information_request";
    mutation.qualified_name = "ppid/ppid.create_information_request";
    mutation.capability_metadata = {
      annotations: { readOnlyHint: false },
      validationTool: validator.name,
    };

    install(
      baseTables({
        institutions: listBuilder([{ id: activeInstitutionId, status: "active" }]),
        mcp_tools: [emptyBuilder(), healthyToolsBuilder([validator, mutation])],
      }),
    );

    const agent = await loadLiveGovAgent();
    const createTool = agent.tools.find((tool) => tool.name === mutation.name);

    expect(createTool?.validationTool).toBe(validator.name);
  });

  it("loads serving knowledge only from eligible owner spaces", async () => {
    install(
      baseTables({
        institutions: listBuilder([
          { id: activeInstitutionId, status: "active" },
          { id: inactiveInstitutionId, status: "inactive" },
        ]),
        lightrag_document_mappings: [
          listBuilder([knowledgeRow("a".repeat(64), "platform", null)]),
          listBuilder([
            knowledgeRow("b".repeat(64), "institution", activeInstitutionId),
            knowledgeRow("c".repeat(64), "institution", inactiveInstitutionId),
          ]),
        ],
      }),
    );

    const agent = await loadLiveGovAgent();

    expect(agent.knowledge.map((item) => item.documentKey)).toEqual([
      "a".repeat(64),
      "b".repeat(64),
    ]);
  });

  it("preserves owner metadata internally on aggregated skills", async () => {
    install(
      baseTables({
        skills: [
          listBuilder([skillRow(platformSkillId, "platform", null)]),
          listBuilder([skillRow(activeInstitutionSkillId, "institution", activeInstitutionId)]),
        ],
        institutions: listBuilder([{ id: activeInstitutionId, status: "active" }]),
      }),
    );

    const agent = await loadLiveGovAgent();

    expect(agent.skills[0]).toMatchObject({
      id: platformSkillId,
      ownerScope: "platform",
      institutionId: null,
    });
    expect(agent.skills[1]).toMatchObject({
      id: activeInstitutionSkillId,
      ownerScope: "institution",
      institutionId: activeInstitutionId,
    });
  });

  it("projects resource manifests without exposing storage locators", async () => {
    const revision = `revision-${platformSkillId}`;
    install(
      baseTables({
        skills: [listBuilder([skillRow(platformSkillId, "platform", null)]), emptyBuilder()],
        skill_package_files: listBuilder([
          {
            revision_id: revision,
            path: "SKILL.md",
            mime_type: "text/markdown",
            byte_size: 20,
            checksum: "a".repeat(64),
            is_text: true,
            storage_key: "private/skill-md",
          },
          {
            revision_id: revision,
            path: "references/alur.md",
            mime_type: "text/markdown",
            byte_size: 10,
            checksum: "b".repeat(64),
            is_text: true,
            storage_key: "private/reference",
          },
        ]),
      }),
    );
    const agent = await loadLiveGovAgent();
    expect(agent.skills[0]?.resources).toEqual([
      expect.objectContaining({ path: "references/alur.md" }),
    ]);
    expect(agent.skills[0]?.resources?.[0]).not.toHaveProperty("storageKey");
    expect(JSON.stringify(agent.skills)).not.toContain("private/reference");
    expect(agent.resourceLocations?.[0]).not.toHaveProperty("storageKey");
    expect(JSON.stringify(agent)).not.toContain("private/reference");
    expect(agent.resourceStorageLocations?.[0]).toHaveProperty("storageKey", "private/reference");
  });

  it("loads explicit Skill and tool capability metadata into the live runtime", async () => {
    const skillMetadata = {
      serviceCode: "research_clearance",
      requirementsTool: "dpmptsp.get_requirements",
      validationTool: "dpmptsp.validate_research_clearance",
      submissionTool: "dpmptsp.submit_research_clearance",
      statusTool: "dpmptsp.get_application_status",
    };
    const skill = skillRow(
      activeInstitutionSkillId,
      "institution",
      activeInstitutionId,
      skillMetadata,
    );
    const tool = toolRow("tool-capability", "institution", activeInstitutionId);
    tool.capability_metadata = {
      annotations: { readOnlyHint: false },
      serviceCode: "research_clearance",
      operationRole: "submission",
      validationTool: "dpmptsp.validate_research_clearance",
    };

    install(
      baseTables({
        skills: [emptyBuilder(), listBuilder([skill])],
        institutions: listBuilder([{ id: activeInstitutionId, status: "active" }]),
        mcp_tools: [emptyBuilder(), healthyToolsBuilder([tool])],
      }),
    );

    const agent = await loadLiveGovAgent();
    expect(agent.skills[0]?.runtimeMetadata).toEqual(skillMetadata);
    expect(agent.tools[0]).toMatchObject({
      serviceCode: "research_clearance",
      operationRole: "submission",
      validationTool: "dpmptsp.validate_research_clearance",
    });
  });

  it("loads shared document/access policies and skill fields exactly once per merged tool", async () => {
    const toolId = "tool-active";
    const documentPolicy = {
      tool_id: toolId,
      operation: "ppid.submit",
      document_policy: {
        operation: "ppid.submit",
        documentFields: [
          {
            fieldKey: "file",
            label: "File",
            required: true,
            minFiles: 1,
            maxFiles: 1,
            allowedMimeTypes: ["application/pdf"],
            maxBytesPerFile: 1048576,
            maxTotalBytes: 1048576,
            uploadMode: "direct",
            adapterPolicyRef: null,
          },
        ],
      },
    };
    const accessPolicy = { tool_id: toolId, access_policy: { allowedOperations: ["ppid.submit"] } };
    const field = {
      id: "field-1",
      skill_id: activeInstitutionSkillId,
      field_key: "nama",
      label: "Nama",
      field_type: "text",
      is_required: true,
      sort_order: 1,
      validation: {},
    };
    install(
      baseTables({
        skills: [
          listBuilder([skillRow(platformSkillId, "platform", null)]),
          listBuilder([skillRow(activeInstitutionSkillId, "institution", activeInstitutionId)]),
        ],
        institutions: listBuilder([{ id: activeInstitutionId, status: "active" }]),
        mcp_tools: [
          emptyBuilder(),
          healthyToolsBuilder([toolRow(toolId, "institution", activeInstitutionId)]),
        ],
        mcp_document_policy_mappings: listBuilder([documentPolicy]),
        mcp_tool_access_policies: listBuilder([accessPolicy]),
        skill_fields: listBuilder([field]),
      }),
    );

    const agent = await loadLiveGovAgent();

    const tool = agent.tools.find((entry) => entry.id === toolId)!;
    expect(tool).toBeDefined();
    expect(tool.documentPolicies).toHaveLength(1);
    expect(tool.documentPolicies[0]).toEqual(documentPolicy.document_policy);
    expect(tool.accessPolicy).toEqual(accessPolicy.access_policy);
    expect(agent.documentPolicies).toHaveLength(1);
    expect(agent.accessPolicies).toHaveLength(1);

    const skill = agent.skills.find((entry) => entry.id === activeInstitutionSkillId)!;
    expect(skill.fields).toHaveLength(1);
    expect(skill.fields[0]).toMatchObject({ id: "field-1", fieldKey: "nama" });
  });
});
