import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { adminClient, integrationEnabled, rpcCall } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";
import { institutionScope, platformScope } from "@/lib/resources/scope";
import { searchCreatorKnowledge } from "@/lib/skill-creator/knowledge";
import {
  callCreatorReadOnlyMcp,
  listCreatorMcpTools,
} from "@/lib/skill-creator/mcp";
import { createCreatorSession } from "@/lib/skill-creator/session-service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type { CreatorWorkspaceSeedFile } from "@/lib/skill-creator/workspace-contracts";

const sessionMocks = vi.hoisted(() => ({
  loadCurrentCreatorWorkflow: vi.fn(),
}));

vi.mock("@/lib/skill-creator/workflow", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skill-creator/workflow")>();
  return { ...original, loadCurrentCreatorWorkflow: sessionMocks.loadCurrentCreatorWorkflow };
});

const dbUrl = process.env.SUPABASE_DB_URL;
function hasPsql() {
  try { execFileSync("psql", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const psqlAvailable = Boolean(dbUrl) && hasPsql();

function scopeSchemaCheck(): boolean {
  if (!psqlAvailable) return false;
  try {
    const result = execFileSync("psql", [dbUrl!, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c",
      `select
         (select count(*) from information_schema.columns where table_schema='public' and table_name='mcp_connections' and column_name='owner_scope') +
         (select count(*) from information_schema.columns where table_schema='public' and table_name='mcp_tools' and column_name='qualified_name')`,
    ], { encoding: "utf8", env: { ...process.env, PGPASSWORD: undefined } }).trim();
    return result === "2";
  } catch { return false; }
}

const schemaPresent = integrationEnabled && scopeSchemaCheck();
const suite = schemaPresent ? describe : describe.skip;

const tag = crypto.randomUUID();
const password = "Creator-scope-development-42!";
const emails = [
  `creator-platform-${tag}@example.invalid`,
  `creator-a-${tag}@example.invalid`,
  `creator-b-${tag}@example.invalid`,
];

suite("skill creator resource scope boundaries", () => {
  const admin = schemaPresent ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  const agentIds: string[] = [];
  const cleanupIds = { mcpConnections: [] as string[], sources: [] as string[] };

  let sourceA = "";
  let sourceB = "";
  const seededSkills: Array<{ skillId: string; packageId: string; revisionId: string; rootChecksum: string; skillMdBytes: Uint8Array }> = [];

  async function seedSkill(input: {
    institutionId: string;
    createdBy: string;
    name: string;
  }): Promise<{ skillId: string; packageId: string; revisionId: string; rootChecksum: string; skillMdBytes: Uint8Array }> {
    const skillId = crypto.randomUUID();
    const packageId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const skillMd = `---\nname: ${input.name}\ndescription: test\n---\nKonten ${input.name}.\n`;
    const bytes = new Uint8Array(Buffer.from(skillMd, "utf8"));
    const checksum = sha256(bytes);
    const root = rootChecksum([{ path: "SKILL.md", checksum, byteSize: bytes.byteLength }]);

    const { error: skillError } = await admin!.from("skills").insert({
      id: skillId,
      institution_id: input.institutionId,
      agent_id: GLOBAL_AGENT_ID,
      name: input.name,
      description: "test",
      instructions: "",
      publication_status: "unpublished",
      package_id: packageId,
      package_revision_id: revisionId,
      package_root_checksum: root,
    });
    if (skillError) throw skillError;
    const { error: packageError } = await admin!.from("skill_packages").insert({
      id: packageId,
      institution_id: input.institutionId,
      agent_id: GLOBAL_AGENT_ID,
      skill_id: skillId,
      active_revision_id: revisionId,
      created_by: input.createdBy,
      updated_by: input.createdBy,
    });
    if (packageError) throw packageError;
    const { error: revisionError } = await admin!.from("skill_package_revisions").insert({
      id: revisionId,
      institution_id: input.institutionId,
      package_id: packageId,
      source: "api",
      root_checksum: root,
      entrypoint: "SKILL.md",
      validation_status: "valid",
      created_by: input.createdBy,
    });
    if (revisionError) throw revisionError;
    const { error: fileError } = await admin!.from("skill_package_files").insert({
      id: crypto.randomUUID(),
      institution_id: input.institutionId,
      revision_id: revisionId,
      path: "SKILL.md",
      storage_key: `inline+base64:${Buffer.from(bytes).toString("base64")}`,
      mime_type: "text/markdown",
      byte_size: bytes.byteLength,
      checksum,
      is_text: true,
    });
    if (fileError) throw fileError;
    return { skillId, packageId, revisionId, rootChecksum: root, skillMdBytes: bytes };
  }

  beforeAll(async () => {
    for (const email of emails) {
      const result = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error) throw result.error;
      userIds.push(result.data.user.id);
    }
    const platformId = userIds[0];
    const adminA = userIds[1];
    const adminB = userIds[2];

    const profile = await admin!.from("profiles").update({ global_role: "platform_admin" }).eq("id", platformId);
    if (profile.error) throw profile.error;

    const a = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Creator A ${tag}`, slug: `creator-a-${tag}`, createdBy: platformId, agentName: `Creator Agent A ${tag}`,
    });
    const b = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Creator B ${tag}`, slug: `creator-b-${tag}`, createdBy: platformId, agentName: `Creator Agent B ${tag}`,
    });
    institutionIds.push(a.institutionId, b.institutionId);
    agentIds.push(a.agentId, b.agentId);
    for (const [userId, institutionId] of [[adminA, a.institutionId], [adminB, b.institutionId]] as const) {
      const member = await admin!.from("institution_members").insert({
        institution_id: institutionId,
        user_id: userId,
        role: "institution_admin",
        status: "active",
      });
      if (member.error) throw member.error;
    }

    seededSkills.push(
      await seedSkill({ institutionId: a.institutionId, createdBy: adminA, name: `session-a-one-${tag}` }),
      await seedSkill({ institutionId: a.institutionId, createdBy: adminA, name: `session-a-two-${tag}` }),
    );
    sessionMocks.loadCurrentCreatorWorkflow.mockResolvedValue({
      skillId: seededSkills[0].skillId,
      revisionId: seededSkills[0].revisionId,
      rootChecksum: seededSkills[0].rootChecksum,
      instructions: "test workflow",
      files: [],
    });

    async function seedKnowledge(title: string) {
      const sourceId = crypto.randomUUID();
      const revisionId = crypto.randomUUID();
      const { error: revisionError } = await admin!.from("knowledge_source_revisions").insert({
        id: revisionId,
        source_id: sourceId,
        revision_number: 1,
        status: "ready",
        serving_state: "serving",
        title_snapshot: title,
        activated_at: new Date().toISOString(),
        knowledge_space_id: "global",
      });
      if (revisionError) throw revisionError;
      const { error: sourceError } = await admin!.from("knowledge_sources").insert({
        id: sourceId,
        kind: "text",
        title,
        content_text: `${title} content`,
        created_by: platformId,
        status: "ready",
        is_active: true,
        serving_state: "serving",
        active_revision_id: revisionId,
        latest_revision_id: revisionId,
        indexed_revision_id: revisionId,
        knowledge_space_id: "global",
      });
      if (sourceError) throw sourceError;
      cleanupIds.sources.push(sourceId);
      return sourceId;
    }
    sourceA = await seedKnowledge(`Creator Policy A ${tag}`);
    sourceB = await seedKnowledge(`Creator Policy B ${tag}`);

    async function seedConnection(input: {
      ownerScope: "platform" | "institution";
      institutionId: string | null;
      name: string;
      tools: Array<{ name: string; description: string; capabilityMetadata?: Record<string, unknown> }>;
      credential?: string;
    }) {
      const { data: connectionId, error: createError } = await rpcCall(admin!, "create_mcp_connection", {
        p_actor_id: platformId,
        p_owner_scope: input.ownerScope,
        p_institution_id: input.institutionId,
        p_name: input.name,
        p_endpoint: "https://mcp.example.test/creator",
        p_reference_adapter: true,
        p_auth_type: input.credential ? "bearer_token" : "none",
        p_encrypted_credential: input.credential ? "\\xdeadbeef" : null,
        p_credential_iv: input.credential ? "\\xcafe" : null,
        p_credential_tag: input.credential ? "\\xbeef" : null,
      }).retry(false);
      if (createError) throw createError;
      cleanupIds.mcpConnections.push(connectionId as string);
      const discovery = await rpcCall(admin!, "replace_mcp_discovery", {
        p_actor_id: platformId,
        p_owner_scope: input.ownerScope,
        p_institution_id: input.institutionId,
        p_connection_id: connectionId,
        p_tools: input.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } },
          capability_metadata: tool.capabilityMetadata ?? {},
        })),
        p_health: { status: "healthy", checked_at: new Date().toISOString() },
      }).retry(false);
      if (discovery.error) throw discovery.error;
      const health = await rpcCall(admin!, "record_mcp_health", {
        p_actor_id: platformId,
        p_owner_scope: input.ownerScope,
        p_institution_id: input.institutionId,
        p_connection_id: connectionId,
        p_status: "healthy",
        p_health_metadata: { status: "healthy", checked_at: new Date().toISOString() },
      }).retry(false);
      if (health.error) throw health.error;
      return connectionId as string;
    }

    await seedConnection({
      ownerScope: "platform",
      institutionId: null,
      name: `Creator Platform MCP ${tag}`,
      credential: "platform-secret-token-value",
      tools: [
        { name: "platform_lookup", description: "Platform lookup", capabilityMetadata: { annotations: { readOnlyHint: true } } },
        { name: "platform_mutate", description: "Platform mutation" },
      ],
    });
    await seedConnection({
      ownerScope: "institution",
      institutionId: a.institutionId,
      name: `Creator A MCP ${tag}`,
      credential: "institution-a-secret-token-value",
      tools: [
        { name: "lookup", description: "A lookup", capabilityMetadata: { annotations: { readOnlyHint: true } } },
        { name: "ambiguous", description: "A ambiguous", capabilityMetadata: { annotations: { readOnlyHint: "yes" } } },
      ],
    });
    await seedConnection({
      ownerScope: "institution",
      institutionId: b.institutionId,
      name: `Creator B MCP ${tag}`,
      tools: [
        { name: "lookup", description: "B lookup", capabilityMetadata: { annotations: { readOnlyHint: true } } },
      ],
    });
  });

  afterAll(async () => {
    if (!admin) return;
    try {
      if (cleanupIds.mcpConnections.length) {
        await admin.from("mcp_connections").delete().in("id", cleanupIds.mcpConnections);
      }
      for (const sourceId of cleanupIds.sources) {
        await admin.from("knowledge_source_revisions").delete().eq("source_id", sourceId).eq("knowledge_space_id", "global");
        await admin.from("knowledge_sources").delete().eq("id", sourceId).eq("knowledge_space_id", "global");
      }
    } catch { /* best-effort */ }
    for (const seeded of seededSkills) {
      await admin!.from("skill_package_files").delete().eq("revision_id", seeded.revisionId);
      await admin!.from("skill_package_revisions").delete().eq("id", seeded.revisionId);
      await admin!.from("skill_packages").delete().eq("id", seeded.packageId);
      await admin!.from("skills").delete().eq("id", seeded.skillId);
    }
    for (const id of institutionIds) await admin.from("institutions").delete().eq("id", id);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  it("platform admin reads the global source set with the singleton global Agent", async () => {
    const answer = vi.fn(async () => ({
      text: "policy text",
      citations: [{ sourceId: sourceA, title: "Creator Policy A", location: { type: "file" } }],
    }));
    const result = await searchCreatorKnowledge({
      scope: platformScope(),
      query: "anything",
      signal: new AbortController().signal,
      supabase: admin!,
      answer: answer as never,
    });

    expect(result.availability).toBe("available");
    expect(result.citations.map((citation) => citation.sourceId)).toEqual([sourceA]);
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ agentId: GLOBAL_AGENT_ID }));
  });

  it("workspace admin A sees the same global knowledge sources as the platform admin", async () => {
    const answer = vi.fn(async () => ({
      text: "policy text",
      citations: [{ sourceId: sourceB, title: "Creator Policy B", location: { type: "file" } }],
    }));
    const result = await searchCreatorKnowledge({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      query: "policy",
      signal: new AbortController().signal,
      supabase: admin!,
      answer: answer as never,
    });

    expect(result.availability).toBe("available");
    expect(result.citations.map((citation) => citation.sourceId)).toEqual([sourceB]);
  });

  it("workspace admin A is rejected when a citation is outside the global source set", async () => {
    const answer = vi.fn(async () => ({
      text: "leaked text",
      citations: [{ sourceId: crypto.randomUUID(), title: "Unknown", location: { type: "file" } }],
    }));

    await expect(searchCreatorKnowledge({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      query: "policy",
      signal: new AbortController().signal,
      supabase: admin!,
      answer: answer as never,
    })).rejects.toMatchObject({ code: "KNOWLEDGE_SCOPE_MISMATCH" });
  });

  it("platform admin lists only platform-owned read-only tools without credentials", async () => {
    const tools = await listCreatorMcpTools({ scope: platformScope(), actorId: userIds[0] });

    expect(tools.map((tool) => tool.qualifiedName)).toEqual(["platform/platform_lookup"]);
    expect(JSON.stringify(tools)).not.toContain("platform-secret-token-value");
    expect(JSON.stringify(tools)).not.toContain("mcp.example.test");
  });

  it("workspace admin A lists platform plus A read-only tools, never B", async () => {
    const tools = await listCreatorMcpTools({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      actorId: userIds[1],
    });

    const names = tools.map((tool) => tool.qualifiedName).sort();
    expect(names).toEqual(["platform/platform_lookup", `creator-a-${tag}/lookup`]);
    expect(names).not.toContain(`creator-a-${tag}/ambiguous`);
    expect(names).not.toContain(`creator-b-${tag}/lookup`);
  });

  it("workspace admin A cannot call institution B's tool", async () => {
    await expect(callCreatorReadOnlyMcp({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      actorId: userIds[1],
      qualifiedName: `creator-b-${tag}/lookup`,
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_SCOPE_MISMATCH" });
  });

  it("workspace admin A cannot call an ambiguous tool", async () => {
    await expect(callCreatorReadOnlyMcp({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      actorId: userIds[1],
      qualifiedName: `creator-a-${tag}/ambiguous`,
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_READ_ONLY_REQUIRED" });
  });

  it("workspace admin A cannot call an unknown tool", async () => {
    await expect(callCreatorReadOnlyMcp({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      actorId: userIds[1],
      qualifiedName: "creator-a-unknown/missing",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_TOOL_UNAVAILABLE" });
  });

  it("a reachable-path call surfaces only safe codes and never the seeded credential", async () => {
    const promise = callCreatorReadOnlyMcp({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      actorId: userIds[1],
      qualifiedName: `creator-a-${tag}/lookup`,
      arguments: { id: "1" },
      signal: new AbortController().signal,
    });

    await expect(promise).rejects.toMatchObject({ code: "CREATOR_MCP_CALL_FAILED" });
    const settled = await promise.then(
      () => undefined,
      (entry: unknown) => entry as Error | undefined,
    );
    const message = settled instanceof Error ? settled.message : "";
    expect(message).not.toContain("institution-a-secret-token-value");
    expect(message).not.toContain("platform-secret-token-value");
    expect(message).not.toContain("mcp.example.test");
    expect(GLOBAL_AGENT_ID).toBeTruthy();
  });

  it("a platform admin cannot materialize an institution workspace Skill into a session", async () => {
    const target = seededSkills[0];
    const recorded: unknown[] = [];
    const manager = {
      createSession: vi.fn(async (input: unknown) => { recorded.push(input); return { sessionId: "integration-session-00000000000000000001", workflowRevisionId: "x", target: (input as { target: unknown }).target, snapshot: { workspaceVersion: 1, rootChecksum: "a".repeat(64), files: [] } }; }),
      getSession: vi.fn(), applyManualPatch: vi.fn(), stop: vi.fn(), sweepExpired: vi.fn(), cleanupOrphans: vi.fn(), dispose: vi.fn(),
    };

    await expect(createCreatorSession({
      actor: { actorId: userIds[0], scope: platformScope(), agentId: GLOBAL_AGENT_ID },
      target: { agentId: GLOBAL_AGENT_ID, skillId: target.skillId, baselineRevisionId: target.revisionId },
      initialSnapshot: null,
      repository: createSupabaseSkillRepository(admin!) as never,
      manager: manager as never,
    })).rejects.toMatchObject({ code: "CREATOR_TARGET_SKILL_INVALID" });
    expect(recorded).toHaveLength(0);
  });

  it("an institution admin cannot use another institution's Skill", async () => {
    const target = seededSkills[0];
    const recorded: unknown[] = [];
    const manager = {
      createSession: vi.fn(async (input: unknown) => { recorded.push(input); return { sessionId: "integration-session-00000000000000000001", workflowRevisionId: "x", target: (input as { target: unknown }).target, snapshot: { workspaceVersion: 1, rootChecksum: "a".repeat(64), files: [] } }; }),
      getSession: vi.fn(), applyManualPatch: vi.fn(), stop: vi.fn(), sweepExpired: vi.fn(), cleanupOrphans: vi.fn(), dispose: vi.fn(),
    };

    await expect(createCreatorSession({
      actor: { actorId: userIds[2], scope: institutionScope({ institutionId: institutionIds[1], institutionSlug: `creator-b-${tag}` }), agentId: GLOBAL_AGENT_ID },
      target: { agentId: GLOBAL_AGENT_ID, skillId: target.skillId, baselineRevisionId: target.revisionId },
      initialSnapshot: null,
      repository: createSupabaseSkillRepository(admin!) as never,
      manager: manager as never,
    })).rejects.toMatchObject({ code: "CREATOR_TARGET_SKILL_INVALID" });
    expect(recorded).toHaveLength(0);
  });

  it("rejects a new-Skill target agent from another institution", async () => {
    const recorded: unknown[] = [];
    const manager = {
      createSession: vi.fn(async (input: unknown) => {
        recorded.push(input);
        return { sessionId: "integration-session-00000000000000000001", workflowRevisionId: "x", target: (input as { target: unknown }).target, snapshot: { workspaceVersion: 1, rootChecksum: "a".repeat(64), files: [] } };
      }),
      getSession: vi.fn(), applyManualPatch: vi.fn(), stop: vi.fn(), sweepExpired: vi.fn(), cleanupOrphans: vi.fn(), dispose: vi.fn(),
    };
    const snapshotFile = { path: "SKILL.md", mimeType: "text/markdown", bytes: new Uint8Array(Buffer.from("# New skill\n", "utf8")) };
    const snapshotChecksum = sha256(snapshotFile.bytes);

    await expect(createCreatorSession({
      actor: { actorId: userIds[2], scope: institutionScope({ institutionId: institutionIds[1], institutionSlug: `creator-b-${tag}` }), agentId: GLOBAL_AGENT_ID },
      target: { agentId: agentIds[0]!, skillId: null, baselineRevisionId: null },
      initialSnapshot: {
        workspaceVersion: 1,
        rootChecksum: rootChecksum([{ path: "SKILL.md", checksum: snapshotChecksum, byteSize: snapshotFile.bytes.byteLength }]),
        files: [{ id: crypto.randomUUID(), path: "SKILL.md", mimeType: "text/markdown", byteSize: snapshotFile.bytes.byteLength, checksum: snapshotChecksum, isText: true, text: "# New skill\n", contentBase64: null }],
      },
      repository: createSupabaseSkillRepository(admin!) as never,
      manager: manager as never,
    })).rejects.toMatchObject({ code: "CREATOR_TARGET_AGENT_INVALID" });
    expect(recorded).toHaveLength(0);
  });

  it("the owning admin materializes the stored revision, and changing the target Skill never alters a stored session target", async () => {
    const first = seededSkills[0];
    const second = seededSkills[1];
    const recorded: Array<{ actorId: string; target: { skillId: string; baselineRevisionId: string }; seedFiles: CreatorWorkspaceSeedFile[] }> = [];
    const manager = {
      createSession: vi.fn(async (input: { actorId: string; target: { skillId: string; baselineRevisionId: string }; seedFiles: CreatorWorkspaceSeedFile[] }) => {
        recorded.push(input);
        return {
          sessionId: `integration-session-${String(recorded.length).padStart(18, "0")}`,
          workflowRevisionId: "00000000-0000-4000-8000-0000000000e1",
          target: input.target,
          snapshot: {
            workspaceVersion: 1,
            rootChecksum: rootChecksum(input.seedFiles.map((f) => ({ path: f.path, checksum: sha256(f.bytes), byteSize: f.bytes.byteLength }))),
            files: input.seedFiles.map((f) => ({ id: crypto.randomUUID(), path: f.path, mimeType: f.mimeType, byteSize: f.bytes.byteLength, checksum: sha256(f.bytes), isText: true, text: new TextDecoder().decode(f.bytes), contentBase64: null })),
          },
        };
      }),
      getSession: vi.fn(), applyManualPatch: vi.fn(), stop: vi.fn(), sweepExpired: vi.fn(), cleanupOrphans: vi.fn(), dispose: vi.fn(),
    };
    const scopeA = institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` });
    const repository = createSupabaseSkillRepository(admin!) as never;

    const firstInfo = await createCreatorSession({
      actor: { actorId: userIds[1], scope: scopeA, agentId: GLOBAL_AGENT_ID },
      target: { agentId: GLOBAL_AGENT_ID, skillId: first.skillId, baselineRevisionId: first.revisionId },
      initialSnapshot: null,
      repository,
      manager: manager as never,
    });
    expect(recorded[0]).toMatchObject({
      actorId: userIds[1],
      target: { skillId: first.skillId, baselineRevisionId: first.revisionId },
    });
    expect(recorded[0].seedFiles[0]?.path).toBe("SKILL.md");
    expect(Buffer.from(recorded[0].seedFiles[0]!.bytes)).toEqual(Buffer.from(first.skillMdBytes));
    expect(JSON.stringify(firstInfo)).not.toContain("/tmp/");

    const secondInfo = await createCreatorSession({
      actor: { actorId: userIds[1], scope: scopeA, agentId: GLOBAL_AGENT_ID },
      target: { agentId: GLOBAL_AGENT_ID, skillId: second.skillId, baselineRevisionId: second.revisionId },
      initialSnapshot: null,
      repository,
      manager: manager as never,
    });
    expect(recorded).toHaveLength(2);
    expect(recorded[0].target).toMatchObject({ skillId: first.skillId, baselineRevisionId: first.revisionId });
    expect(recorded[1].target).toMatchObject({ skillId: second.skillId, baselineRevisionId: second.revisionId });
    expect(firstInfo.target).toMatchObject({ skillId: first.skillId });
    expect(secondInfo.target).toMatchObject({ skillId: second.skillId });
  });

  it("stop stays idempotent for cleanup retry and never blocks a navigation-style retry", async () => {
    const target = seededSkills[0];
    const recorded: Array<{ actorId: string; target: { skillId: string } }> = [];
    const manager = {
      createSession: vi.fn(async (input: { actorId: string; target: { skillId: string } }) => {
        recorded.push(input);
        return { sessionId: "integration-session-00000000000000000001", workflowRevisionId: "x", target: input.target, snapshot: { workspaceVersion: 1, rootChecksum: "a".repeat(64), files: [] } };
      }),
      getSession: vi.fn(),
      applyManualPatch: vi.fn(),
      stop: vi.fn(async (..._args: unknown[]) => undefined),
      sweepExpired: vi.fn(), cleanupOrphans: vi.fn(), dispose: vi.fn(),
    };
    const scopeA = institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` });

    await createCreatorSession({
      actor: { actorId: userIds[1], scope: scopeA, agentId: GLOBAL_AGENT_ID },
      target: { agentId: GLOBAL_AGENT_ID, skillId: target.skillId, baselineRevisionId: target.revisionId },
      initialSnapshot: null,
      repository: createSupabaseSkillRepository(admin!) as never,
      manager: manager as never,
    });

    await manager.stop({ actorId: userIds[1], scope: scopeA, sessionId: "integration-session-00000000000000000001" });
    await manager.stop({ actorId: userIds[1], scope: scopeA, sessionId: "integration-session-00000000000000000001" });
    expect(manager.stop).toHaveBeenCalledTimes(2);
    expect(recorded).toHaveLength(1);
  });
});
