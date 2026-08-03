import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { institutionScope, platformScope } from "@/lib/resources/scope";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";
import {
  createCreatorBootstrapRepository,
  loadCurrentCreatorWorkflow,
  loadCreatorPageBootstrap,
  loadPinnedCreatorWorkflow,
} from "@/lib/skill-creator/workflow";
import { CREATOR_TOOL_NAMES } from "@/lib/skill-creator/tools";

const WORKFLOW_SKILL_ID = "00000000-0000-4000-8000-0000000000c1";

describe("Skill Creator lifecycle boundaries (static)", () => {
  it("the AI tool registry exposes no lifecycle tool", () => {
    const lifecycleVerbs = [
      "save", "publish", "unpublish", "archive", "restore",
      "hard_delete", "hardDelete", "commit", "duplicate",
    ];
    for (const verb of lifecycleVerbs) {
      expect(CREATOR_TOOL_NAMES).not.toContain(verb);
    }
    expect(CREATOR_TOOL_NAMES).toEqual([
      "ask_admin",
      "exec_shell",
      "search_knowledge",
      "call_read_only_mcp",
      "define_test_cases",
      "run_validation",
      "run_behavioral_evaluation",
      "report_ready",
    ]);
  });

  it("keeps lifecycle services outside the model and Creator tool ports", () => {
    for (const relativePath of [
      "lib/skill-creator/model.ts",
      "lib/skill-creator/tools.ts",
      "lib/skill-creator/production.ts",
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
      expect(source).not.toMatch(/createSkillRevisionService|createSkillLifecycleService/);
      expect(source).not.toMatch(/saveSkillAction|publishSkillAction|unpublishSkillAction|archiveSkillAction|restoreSkillAction/);
    }
  });

  it("does not expose a save or publish capability to a system workflow session", () => {
    expect(CREATOR_TOOL_NAMES).not.toContain("save" as never);
    expect(CREATOR_TOOL_NAMES).not.toContain("publish" as never);
    expect(CREATOR_TOOL_NAMES).not.toContain("commit" as never);
  });

  it("the streaming run route exposes only POST and imports no lifecycle actions", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "app/api/skill-creator/run/route.ts"),
      "utf8",
    );
    expect(source).toMatch(/export async function POST/);
    expect(source).not.toMatch(
      /saveSkill|publishSkill|unpublishSkill|archiveSkill|restoreSkill|hardDeleteSkill|createSkillLifecycleService/,
    );
    expect(source).not.toMatch(/\(management\)/);
  });

  it("the orchestrator runs only Creator tools and never references lifecycle actions", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "lib/skill-creator/orchestrator.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/\b(publish|unpublish|archive|restore|hardDelete)\b/);
  });
});

const dbUrl = process.env.SUPABASE_DB_URL;
function hasPsql() {
  try { execFileSync("psql", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const psqlAvailable = Boolean(dbUrl) && hasPsql();

function lifecycleSchemaCheck(): boolean {
  if (!psqlAvailable) return false;
  try {
    const result = execFileSync("psql", [dbUrl!, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c",
      `select
         (select count(*) from information_schema.columns where table_schema='public' and table_name='skills' and column_name='system_role') +
         (select count(*) from information_schema.columns where table_schema='public' and table_name='skills' and column_name='publication_status') +
         (select count(*) from information_schema.columns where table_schema='public' and table_name='skills' and column_name='package_revision_id')`,
    ], { encoding: "utf8", env: { ...process.env, PGPASSWORD: undefined } }).trim();
    return result === "3";
  } catch { return false; }
}

const schemaPresent = integrationEnabled && lifecycleSchemaCheck();
const suite = schemaPresent ? describe : describe.skip;

const tag = crypto.randomUUID();
const password = "Creator-lifecycle-development-42!";
const emails = [
  `creator-lifecycle-${tag}@example.invalid`,
  `creator-lifecycle-institution-${tag}@example.invalid`,
];

function skillMarkdown(name: string) {
  return `---\nname: ${name}\ndescription: Description for ${name}.\n---\nJawab ringkas dan faktual.\n`;
}

async function commitSkill(
  repo: ReturnType<typeof createSupabaseSkillRepository>,
  actorId: string,
  skillId: string | null,
  expectedLockVersion: number,
  text: string,
) {
  const service = createSkillRevisionService(repo);
  return service.commit({
    actorId,
    scope: platformScope(),
    agentId: GLOBAL_AGENT_ID,
    skillId,
    packageId: null,
    stagedUploadId: null,
    expectedLockVersion,
    source: "manual",
    modelName: null,
    files: [{ path: "SKILL.md", bytes: new TextEncoder().encode(text) }],
  });
}

suite("skill creator lifecycle integration", () => {
  const admin = schemaPresent ? adminClient() : null;
  let platformUserId = "";
  let institutionAdminId = "";
  let institutionId = "";
  let institutionSlug = "";
  let originalWorkflowState: {
    publication_status: "published" | "unpublished";
    archived_at: string | null;
    package_revision_id: string;
  } | null = null;
  const cleanupSkillIds: string[] = [];

  beforeAll(async () => {
    for (const email of emails) {
      const result = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error) throw result.error;
    }
    platformUserId = (await admin!.auth.admin.listUsers()).data.users
      .find((user) => user.email === emails[0])!.id;
    institutionAdminId = (await admin!.auth.admin.listUsers()).data.users
      .find((user) => user.email === emails[1])!.id;

    const profile = await admin!.from("profiles")
      .update({ global_role: "platform_admin" })
      .eq("id", platformUserId);
    if (profile.error) throw profile.error;

    institutionSlug = `creator-lifecycle-${tag}`;
    const created = await admin!.from("institutions").insert({
      name: `Creator Lifecycle ${tag}`,
      slug: institutionSlug,
      created_by: platformUserId,
    }).select("id").single();
    if (created.error) throw created.error;
    institutionId = created.data.id;
    const member = await admin!.from("institution_members").insert({
      institution_id: institutionId,
      user_id: institutionAdminId,
      role: "institution_admin",
      status: "active",
    });
    if (member.error) throw member.error;

    const { data: workflow } = await admin!.from("skills")
      .select("publication_status, archived_at, package_revision_id")
      .eq("system_role", "skill_creator_workflow")
      .maybeSingle();
    if (workflow) {
      originalWorkflowState = workflow;
    }
  });

  afterAll(async () => {
    if (!admin) return;
    try {
      for (const skillId of cleanupSkillIds) {
        await admin.from("skills").delete().eq("id", skillId);
      }
      // Shared-state risk: the workflow tests below unpublish/archive the real
      // system workflow row and commit a new revision onto it. This suite must
      // restore the pre-test pointer and publication state, otherwise an
      // interrupted run can leave the workflow unpublished or pointing at a
      // leaked revision. Newly committed revision rows themselves are immutable
      // and intentionally leak; restoring package_revision_id keeps the active
      // pointer safe for later runs.
      if (originalWorkflowState) {
        await admin.from("skills")
          .update({
            publication_status: originalWorkflowState.publication_status,
            archived_at: originalWorkflowState.archived_at,
            package_revision_id: originalWorkflowState.package_revision_id,
          })
          .eq("system_role", "skill_creator_workflow");
      }
    } catch { /* best-effort */ }
    if (institutionId) await admin.from("institutions").delete().eq("id", institutionId);
    for (const email of emails) {
      const user = (await admin.auth.admin.listUsers()).data.users.find((entry) => entry.email === email);
      if (user) await admin.auth.admin.deleteUser(user.id);
    }
  });

  it("new Creator working state saves an unpublished immutable revision through the existing service", async () => {
    const repo = createSupabaseSkillRepository();
    const commit = await commitSkill(
      repo, platformUserId, null, 1, skillMarkdown(`creator-demo-${tag}`),
    );
    expect(commit.status).toBe("success");
    if (commit.status !== "success") return;
    cleanupSkillIds.push(commit.skillId);

    const { data: skill } = await admin!.from("skills")
      .select("publication_status, lock_version, package_revision_id")
      .eq("id", commit.skillId)
      .single();
    expect(skill?.publication_status).toBe("unpublished");
    expect(skill?.package_revision_id).toBe(commit.revisionId);
    expect(skill?.lock_version).toBe(1);
  });

  it("explicit admin publish makes the new Skill appear in loadLiveGovAgent", async () => {
    const repo = createSupabaseSkillRepository();
    const commit = await commitSkill(
      repo, platformUserId, null, 1, skillMarkdown(`creator-live-${tag}`),
    );
    expect(commit.status).toBe("success");
    if (commit.status !== "success") return;
    cleanupSkillIds.push(commit.skillId);

    const lifecycle = createSkillLifecycleService(repo);
    const publish = await lifecycle.publish(
      { actorId: platformUserId, scope: platformScope(), agentId: GLOBAL_AGENT_ID },
      commit.skillId,
      1,
    );
    expect(publish.status).toBe("success");

    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const live = await loadLiveGovAgent(null, GLOBAL_AGENT_ID);
    const liveSkill = live.skills.find((entry) => entry.id === commit.skillId);
    expect(liveSkill).toBeDefined();
    expect(liveSkill!.packageRevisionId).toBe(commit.revisionId);
  });

  it("saving a published Skill creates a new immutable revision that the next live load uses immediately", async () => {
    const repo = createSupabaseSkillRepository();
    const commit = await commitSkill(
      repo, platformUserId, null, 1, skillMarkdown(`creator-pub-${tag}`),
    );
    expect(commit.status).toBe("success");
    if (commit.status !== "success") return;
    cleanupSkillIds.push(commit.skillId);

    await admin!.from("skills").update({ publication_status: "published" }).eq("id", commit.skillId);

    const next = await commitSkill(
      repo, platformUserId, commit.skillId, 1, skillMarkdown(`creator-pub-${tag}`),
    );
    expect(next.status).toBe("success");
    if (next.status !== "success") return;
    expect(next.revisionId).not.toBe(commit.revisionId);

    const { data: skill } = await admin!.from("skills")
      .select("package_revision_id")
      .eq("id", commit.skillId)
      .single();
    expect(skill?.package_revision_id).toBe(next.revisionId);

    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const live = await loadLiveGovAgent(null, GLOBAL_AGENT_ID);
    expect(live.skills.find((entry) => entry.id === commit.skillId)?.packageRevisionId)
      .toBe(next.revisionId);
  });

  it("stale lock save returns conflict and leaves the previous revision active", async () => {
    const repo = createSupabaseSkillRepository();
    const commit = await commitSkill(
      repo, platformUserId, null, 1, skillMarkdown(`creator-conflict-${tag}`),
    );
    expect(commit.status).toBe("success");
    if (commit.status !== "success") return;
    cleanupSkillIds.push(commit.skillId);

    const stale = await commitSkill(
      repo, platformUserId, commit.skillId, 99, skillMarkdown(`creator-conflict-${tag}`),
    );
    expect(stale.status).toBe("conflict");

    const { data: skill } = await admin!.from("skills")
      .select("package_revision_id, lock_version")
      .eq("id", commit.skillId)
      .single();
    expect(skill?.package_revision_id).toBe(commit.revisionId);
    expect(skill?.lock_version).toBe(1);
  });

  it("institution admin cannot edit the platform system workflow", async () => {
    const repo = createSupabaseSkillRepository();
    const service = createSkillRevisionService(repo);
    const scope = institutionScope({ institutionId, institutionSlug });

    await expect(service.load({
      scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: WORKFLOW_SKILL_ID,
    })).rejects.toThrow("Skill tidak ditemukan");
  });

  // The next two tests mutate the real system workflow row (unpublish/archive/
  // republish and a revision commit) and are the reason afterAll restores the
  // pre-test publication state and package_revision_id.
  it("unpublishing or archiving the workflow makes new page bootstrap unavailable while pinned revisions stay immutable", async () => {
    const repo = createCreatorBootstrapRepository();

    const before = await loadCreatorPageBootstrap();
    expect(before.status).toBe("available");
    if (before.status !== "available") return;
    const activeRevision = before.workflowRevisionId;

    const revisionBefore = await repo.loadRevision({
      scope: platformScope(),
      agentId: GLOBAL_AGENT_ID,
      skillId: WORKFLOW_SKILL_ID,
      revisionId: activeRevision,
    });
    expect(revisionBefore).toBeTruthy();

    await admin!.from("skills")
      .update({ publication_status: "unpublished" })
      .eq("system_role", "skill_creator_workflow");
    const unpublished = await loadCreatorPageBootstrap();
    expect(unpublished).toMatchObject({ status: "unavailable", code: "CREATOR_WORKFLOW_UNPUBLISHED" });

    await admin!.from("skills")
      .update({ publication_status: "published", archived_at: new Date().toISOString() })
      .eq("system_role", "skill_creator_workflow");
    const archived = await loadCreatorPageBootstrap();
    expect(archived).toMatchObject({ status: "unavailable", code: "CREATOR_WORKFLOW_ARCHIVED" });

    await admin!.from("skills")
      .update({ publication_status: "published", archived_at: null })
      .eq("system_role", "skill_creator_workflow");

    const revisionAfter = await repo.loadRevision({
      scope: platformScope(),
      agentId: GLOBAL_AGENT_ID,
      skillId: WORKFLOW_SKILL_ID,
      revisionId: activeRevision,
    });
    expect(revisionAfter?.rootChecksum).toBe(revisionBefore!.rootChecksum);
  });

  it("restoring and republishing makes new sessions use the newest active revision without drifting a pinned one", async () => {
    const repo = createCreatorBootstrapRepository();

    const before = await loadCurrentCreatorWorkflow(repo);
    const pinnedRevision = before.revisionId;

    const next = await commitSkill(
      createSupabaseSkillRepository(),
      platformUserId,
      WORKFLOW_SKILL_ID,
      1,
      skillMarkdown("system-internal-skill-creator-workflow-20260801"),
    );
    expect(next.status).toBe("success");
    if (next.status !== "success") return;

    const current = await loadCurrentCreatorWorkflow(repo);
    expect(current.revisionId).toBe(next.revisionId);

    const pinned = await loadPinnedCreatorWorkflow(repo, pinnedRevision);
    expect(pinned.revisionId).toBe(pinnedRevision);
    expect(pinned.revisionId).not.toBe(next.revisionId);
  });
});
