import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";
import { institutionScope, platformScope } from "@/lib/resources/scope";
import { searchCreatorKnowledge } from "@/lib/skill-creator/knowledge";
import {
  callCreatorReadOnlyMcp,
  listCreatorMcpTools,
} from "@/lib/skill-creator/mcp";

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
  const cleanupIds = { mcpConnections: [] as string[], sources: [] as string[] };

  let sourceA = "";
  let sourceB = "";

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
    for (const [userId, institutionId] of [[adminA, a.institutionId], [adminB, b.institutionId]] as const) {
      const member = await admin!.from("institution_members").insert({
        institution_id: institutionId,
        user_id: userId,
        role: "institution_admin",
        status: "active",
      });
      if (member.error) throw member.error;
    }

    async function seedKnowledge(institutionId: string, title: string) {
      const sourceId = crypto.randomUUID();
      const revisionId = crypto.randomUUID();
      const { error: revisionError } = await admin!.from("knowledge_source_revisions").insert({
        id: revisionId,
        institution_id: institutionId,
        source_id: sourceId,
        revision_number: 1,
        status: "ready",
        serving_state: "serving",
        activated_at: new Date().toISOString(),
      });
      if (revisionError) throw revisionError;
      const { error: sourceError } = await admin!.from("knowledge_sources").insert({
        id: sourceId,
        institution_id: institutionId,
        kind: "text",
        title,
        content_text: `${title} content`,
        created_by: platformId,
        status: "ready",
        is_active: true,
        serving_state: "serving",
        active_revision_id: revisionId,
      });
      if (sourceError) throw sourceError;
      cleanupIds.sources.push(sourceId);
      return sourceId;
    }
    sourceA = await seedKnowledge(a.institutionId, `Creator Policy A ${tag}`);
    sourceB = await seedKnowledge(b.institutionId, `Creator Policy B ${tag}`);

    async function seedConnection(input: {
      ownerScope: "platform" | "institution";
      institutionId: string | null;
      name: string;
      tools: Array<{ name: string; description: string; capabilityMetadata?: Record<string, unknown> }>;
      credential?: string;
    }) {
      const { data: connectionId, error: createError } = await (admin!.rpc as any)("create_mcp_connection", {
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
      const discovery = await (admin!.rpc as any)("replace_mcp_discovery", {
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
      const health = await (admin!.rpc as any)("record_mcp_health", {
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
        await admin.from("knowledge_source_revisions").delete().eq("source_id", sourceId);
        await admin.from("knowledge_sources").delete().eq("id", sourceId);
      }
    } catch { /* best-effort */ }
    for (const id of institutionIds) await admin.from("institutions").delete().eq("id", id);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  it("platform admin receives no_platform_knowledge_model without querying an institution", async () => {
    const answer = vi.fn();
    const result = await searchCreatorKnowledge({
      scope: platformScope(),
      query: "anything",
      signal: new AbortController().signal,
      supabase: admin!,
      answer: answer as never,
    });

    expect(result).toEqual({ availability: "no_platform_knowledge_model", text: "", citations: [] });
    expect(answer).not.toHaveBeenCalled();
  });

  it("workspace admin A sees only its own knowledge sources", async () => {
    const answer = vi.fn(async () => ({
      text: "policy text",
      citations: [{ sourceId: sourceA, title: "Creator Policy A", location: { type: "file" } }],
    }));
    const result = await searchCreatorKnowledge({
      scope: institutionScope({ institutionId: institutionIds[0], institutionSlug: `creator-a-${tag}` }),
      query: "policy",
      signal: new AbortController().signal,
      supabase: admin!,
      answer: answer as never,
    });

    expect(result.availability).toBe("available");
    expect(result.citations.map((citation) => citation.sourceId)).toEqual([sourceA]);
  });

  it("workspace admin A is rejected when a citation belongs to institution B", async () => {
    const answer = vi.fn(async () => ({
      text: "leaked text",
      citations: [{ sourceId: sourceB, title: "Creator Policy B", location: { type: "file" } }],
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
});
