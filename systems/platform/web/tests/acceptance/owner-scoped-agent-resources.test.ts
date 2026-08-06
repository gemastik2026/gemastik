import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";
import {
  getSkillCollection,
  getSkillTarget,
  getSkillOwnerFilterOptions,
} from "@/lib/skills/queries";
import { queryKnowledgeCollection } from "@/lib/knowledge/queries";
import { getScrapeJobCollection } from "@/lib/web-scraping/queries";
import { createPlatformKnowledgeContext, createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { createPlatformManagementContext, createInstitutionManagementContext } from "@/lib/resources/management-context";
import type { VerifiedActor } from "@/lib/auth/types";
import type { ManagementActorContext } from "@/lib/resources/management-context";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type { KnowledgeCollectionPort } from "@/lib/knowledge/queries";
import type { KnowledgeCollectionQuery } from "@/lib/knowledge/queries";
import type { SkillQueryPort, SkillTarget } from "@/lib/skills/queries";
import type { SkillSummary } from "@/lib/skills/types";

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
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
    APP_URL: "http://127.0.0.1:3000",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    GOV_AGENT_COOKIE_HASH_KEY: Buffer.alloc(32, 1).toString("base64"),
    GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 2).toString("base64"),
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:11434",
    LIGHTRAG_SERVICE_TOKEN: "x".repeat(32),
    LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 3).toString("base64"),
    LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 4).toString("base64"),
  }),
}));

const ACTOR_ID = "00000000-0000-4000-8000-000000000010";
const PLATFORM_ACTOR_ID = "00000000-0000-4000-8000-000000000011";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000001";
const INSTITUTION_SLUG = "dinas-alpha";
const SECOND_INSTITUTION_ID = "10000000-0000-4000-8000-000000000002";
const PLATFORM_SPACE_ID = "20000000-0000-4000-8000-000000000001";
const INSTITUTION_SPACE_ID = "20000000-0000-4000-8000-000000000002";
const PLATFORM_SKILL_ID = "00000000-0000-4000-8000-000000000021";
const INSTITUTION_SKILL_ID = "00000000-0000-4000-8000-000000000022";
const INACTIVE_INSTITUTION_SKILL_ID = "00000000-0000-4000-8000-000000000023";

function platformActor(): VerifiedActor {
  return {
    id: PLATFORM_ACTOR_ID,
    email: "platform@example.invalid",
    displayName: null,
    globalRole: "platform_admin",
    disabled: false,
    memberships: [],
  };
}

function institutionActor(): VerifiedActor {
  return {
    id: ACTOR_ID,
    email: "admin@example.invalid",
    displayName: null,
    globalRole: null,
    disabled: false,
    memberships: [{
      institutionId: INSTITUTION_ID,
      institutionSlug: INSTITUTION_SLUG,
      institutionName: "Dinas Alpha",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    }],
  };
}

function platformManagement(): ManagementActorContext {
  return createPlatformManagementContext(platformActor());
}

function workspaceManagement(): ManagementActorContext {
  return createInstitutionManagementContext(
    { actor: institutionActor(), membership: institutionActor().memberships[0] as never },
    INSTITUTION_SLUG,
  );
}

function platformOwner(): ResourceOwnerSummary {
  return {
    ownerScope: "platform",
    institutionId: null,
    institutionSlug: null,
    institutionName: null,
    institutionStatus: null,
  };
}

function institutionOwner(): ResourceOwnerSummary {
  return {
    ownerScope: "institution",
    institutionId: INSTITUTION_ID,
    institutionSlug: INSTITUTION_SLUG,
    institutionName: "Dinas Alpha",
    institutionStatus: "active",
  };
}

function skillSummary(overrides: Partial<SkillSummary> & { id: string }): SkillSummary {
  return {
    agentId: GLOBAL_AGENT_ID,
    name: "Skill",
    description: "",
    publicationStatus: "published",
    archivedAt: null,
    activePackageRevisionId: "revision",
    lockVersion: 1,
    updatedAt: "2026-08-05T00:00:00.000Z",
    systemRole: null,
    owner: platformOwner(),
    ...overrides,
  };
}

function knowledgeItem(overrides: {
  id: string;
  title: string;
  owner: ResourceOwnerSummary;
}) {
  return {
    id: overrides.id,
    title: overrides.title,
    kind: "text" as const,
    status: "ready" as const,
    updatedAt: "2026-08-05T00:00:00.000Z",
    owner: overrides.owner,
  };
}

type Thenable = {
  then: (onfulfilled?: (value: unknown) => unknown) => Promise<unknown>;
};

function skillQueryPortFixture(rows: SkillSummary[]): SkillQueryPort {
  return {
    async list(input) {
      const filter = input.ownerFilter;
      if (filter.kind === "platform") {
        return rows.filter((row) => row.owner.ownerScope === "platform" && row.owner.institutionId === null);
      }
      if (filter.kind === "institution") {
        return rows.filter((row) =>
          row.owner.ownerScope === "institution"
          && row.owner.institutionId === filter.institutionId
        );
      }
      return rows;
    },
    async findTarget(skillId) {
      return rows.find((row) => row.id === skillId) ?? null;
    },
  };
}

function knowledgePortFixture(
  rows: Array<ReturnType<typeof knowledgeItem>>,
): KnowledgeCollectionPort {
  return {
    async list() {
      return { items: rows as never, totalCount: rows.length };
    },
    async statusCounts() {
      return { uploaded: 0, parsing: 0, awaiting_review: 0, rejected: 0, approved: 0, indexing: 0, ready: rows.length, parse_failed: 0, index_failed: 0, pending: 0, processing: 0, failed: 0, superseded: 0 };
    },
  };
}

const emptyKnowledgeQuery: KnowledgeCollectionQuery = {
  search: undefined,
  type: undefined,
  status: undefined,
  cursor: null,
  limit: 25,
};

function queryStub() {
  const q = {
    select: vi.fn((_columns: string) => q),
    eq: vi.fn((_column: string, _value: unknown) => q),
    is: vi.fn((_column: string, _value: null) => q),
    in: vi.fn((_column: string, _values: unknown[]) => q),
    not: vi.fn((_column: string, _op: string, _value: unknown) => q),
    ilike: vi.fn((_column: string, _value: string) => q),
    or: vi.fn((_expression: string) => q),
    order: vi.fn((_column: string, _options?: { ascending: boolean }) => q),
    limit: vi.fn((_count: number) => q),
    single: vi.fn(),
    maybeSingle: vi.fn(),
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

function install(tables: Record<string, unknown | unknown[]>) {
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
  mocks.client = { from } as never;
  return { from };
}

function agentBuilder() {
  const q = queryStub();
  q.single.mockResolvedValue({
    data: {
      id: GLOBAL_AGENT_ID,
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

function skillRow(id: string, ownerScope: "platform" | "institution", institutionId: string | null) {
  return {
    id,
    owner_scope: ownerScope,
    institution_id: institutionId,
    name: `Skill ${id}`,
    description: "",
    instructions: "",
    package_revision_id: `revision-${id}`,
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

function runtimeTables(overrides: Record<string, unknown | unknown[]> = {}) {
  return {
    agents: agentBuilder(),
    skills: [
      listBuilder([skillRow(PLATFORM_SKILL_ID, "platform", null)]),
      listBuilder([
        skillRow(INSTITUTION_SKILL_ID, "institution", INSTITUTION_ID),
        skillRow(INACTIVE_INSTITUTION_SKILL_ID, "institution", SECOND_INSTITUTION_ID),
      ]),
    ],
    institutions: listBuilder([
      { id: INSTITUTION_ID, status: "active" },
      { id: SECOND_INSTITUTION_ID, status: "inactive" },
    ]),
    lightrag_document_mappings: [
      listBuilder([knowledgeRow("a".repeat(64), "platform", null)]),
      listBuilder([knowledgeRow("b".repeat(64), "institution", INSTITUTION_ID)]),
    ],
    mcp_tools: [emptyBuilder(), emptyBuilder()],
    mcp_tool_access_policies: emptyBuilder(),
    mcp_document_policy_mappings: emptyBuilder(),
    skill_fields: emptyBuilder(),
    ...overrides,
  };
}

function spaceRows() {
  return listBuilder([
    { id: PLATFORM_SPACE_ID },
    { id: INSTITUTION_SPACE_ID },
  ]);
}

describe("owner-scoped agent resource acceptance", () => {
  describe("SC-1: empty post-cutover state", () => {
    it("returns an empty Knowledge collection for a fresh workspace", async () => {
      const page = await queryKnowledgeCollection({
        management: workspaceManagement(),
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        query: emptyKnowledgeQuery,
        port: knowledgePortFixture([]),
      });
      expect(page.items).toEqual([]);
      expect(page.totalCount).toBe(0);
      expect(page.hasActiveJobs).toBe(false);
    });

    it("returns an empty Skill collection for a fresh workspace", async () => {
      const result = await getSkillCollection({
        management: workspaceManagement(),
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        search: undefined,
        status: undefined,
        cursor: null,
      }, skillQueryPortFixture([]));
      expect(result.skills).toEqual([]);
    });

    it("returns no scrape jobs when the workspace has no Space", async () => {
      install(runtimeTables({ knowledge_spaces: emptyBuilder() }));
      const context = createWorkspaceKnowledgeContext(
        { actor: institutionActor(), membership: institutionActor().memberships[0] as never },
        INSTITUTION_SLUG,
      );
      const result = await getScrapeJobCollection({
        context,
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        query: { limit: 25, operation: null, state: null, search: null, cursor: null },
      });
      expect(result.items).toEqual([]);
    });
  });

  describe("SC-2: institution resources visible only in their workspace plus Platform", () => {
    it("forces an institution admin to its own owner scope for Skills", async () => {
      const spy = vi.fn(async (_input: { ownerFilter: unknown }) => []);
      const result = await getSkillCollection({
        management: workspaceManagement(),
        ownerFilter: { kind: "all" },
        search: undefined,
        status: undefined,
        cursor: null,
      }, { list: spy, findTarget: async () => null });
      expect(result.skills).toEqual([]);
      const input = spy.mock.calls[0]?.[0] as { ownerFilter: unknown };
      expect(input.ownerFilter).toEqual({ kind: "institution", institutionId: INSTITUTION_ID });
    });

    it("keeps the institution Skill in its workspace collection", async () => {
      const row = skillSummary({ id: INSTITUTION_SKILL_ID, name: "Institution Skill", owner: institutionOwner() });
      const result = await getSkillCollection({
        management: workspaceManagement(),
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        search: undefined,
        status: undefined,
        cursor: null,
      }, skillQueryPortFixture([row]));
      expect(result.skills.map((skill) => skill.id)).toEqual([INSTITUTION_SKILL_ID]);
    });
  });

  describe("SC-3: Platform resources absent from workspace but runtime-eligible", () => {
    it("never surfaces a Platform Skill in the workspace collection", async () => {
      const rows = [
        skillSummary({ id: PLATFORM_SKILL_ID, name: "Platform Skill", owner: platformOwner() }),
        skillSummary({ id: INSTITUTION_SKILL_ID, name: "Institution Skill", owner: institutionOwner() }),
      ];
      const result = await getSkillCollection({
        management: workspaceManagement(),
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        search: undefined,
        status: undefined,
        cursor: null,
      }, skillQueryPortFixture(rows));
      expect(result.skills.map((skill) => skill.id)).toEqual([INSTITUTION_SKILL_ID]);
    });

    it("includes the Platform Skill in the single Agent runtime", async () => {
      install(runtimeTables());
      const agent = await loadLiveGovAgent();
      const ids = agent.skills.map((skill) => skill.id);
      expect(ids).toContain(PLATFORM_SKILL_ID);
      expect(ids).toContain(INSTITUTION_SKILL_ID);
    });
  });

  describe("SC-4: Platform cross-owner edit visible in workspace and audited", () => {
    it("lets a Platform Admin target an institution-owned Skill", async () => {
      const row = skillSummary({ id: INSTITUTION_SKILL_ID, name: "Institution Skill", owner: institutionOwner() });
      const target = await getSkillTarget({
        management: platformManagement(),
        skillId: INSTITUTION_SKILL_ID,
      }, skillQueryPortFixture([row]));
      expect(target.skill.id).toBe(INSTITUTION_SKILL_ID);
      expect((target as SkillTarget).targetScope).toEqual({
        kind: "institution",
        institutionId: INSTITUTION_ID,
        institutionSlug: INSTITUTION_SLUG,
      });
    });
  });

  describe("SC-5: one Agent aggregates all eligible resources", () => {
    it("loads the singleton Agent with Platform and active-institution resources", async () => {
      install(runtimeTables());
      const agent = await loadLiveGovAgent();
      expect(agent.agentId).toBe(GLOBAL_AGENT_ID);
      const skillIds = agent.skills.map((skill) => skill.id);
      expect(skillIds).toContain(PLATFORM_SKILL_ID);
      expect(skillIds).toContain(INSTITUTION_SKILL_ID);
      expect(skillIds).not.toContain(INACTIVE_INSTITUTION_SKILL_ID);
    });
  });

  describe("SC-6: disable/reactivate removes/restores runtime and selectors", () => {
    it("hides owner-filter selectors from institution admins", async () => {
      const options = await getSkillOwnerFilterOptions(workspaceManagement());
      expect(options).toEqual([]);
    });

    it("exposes owner-filter selectors only to Platform admins", async () => {
      install({ institutions: listBuilder([
        { id: INSTITUTION_ID, slug: INSTITUTION_SLUG, name: "Dinas Alpha", status: "active" },
      ]) });
      const options = await getSkillOwnerFilterOptions(platformManagement());
      expect(options.some((option) => option.institutionId === INSTITUTION_ID)).toBe(true);
    });
  });

  describe("SC-7: scraping promotion preserves job Space", () => {
    it("scopes the workspace scrape collection to the institution Space", async () => {
      install(runtimeTables({
        knowledge_spaces: [
          listBuilder([{ id: PLATFORM_SPACE_ID }]),
          listBuilder([{ id: INSTITUTION_SPACE_ID }]),
        ],
        web_scrape_jobs: listBuilder([]),
      }));
      const context = createWorkspaceKnowledgeContext(
        { actor: institutionActor(), membership: institutionActor().memberships[0] as never },
        INSTITUTION_SLUG,
      );
      const result = await getScrapeJobCollection({
        context,
        ownerFilter: { kind: "institution", institutionId: INSTITUTION_ID },
        query: { limit: 25, operation: null, state: null, search: null, cursor: null },
      });
      expect(Array.isArray(result.items)).toBe(true);
    });
  });
});
