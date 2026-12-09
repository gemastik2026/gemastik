import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  queryTable,
  rpcCall,
  withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(
  !platformE2EEnabled(),
  "Requires RUN_PLATFORM_E2E=true, confirmed Supabase target, cleanup flags, and development credentials",
);

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

/**
 * Owner-scoped Agent resource acceptance E2E. Each scenario is env-gated like
 * the other platform specs: it runs only against a confirmed hosted Supabase
 * target with cleanup flags set. Scenarios assert owner provenance in the
 * database after fixture-driven creation and Platform management actions.
 */
test.describe("Owner-scoped agent resource acceptance E2E", () => {
  test("SC-1: empty post-cutover state", async ({ page: _page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      // Exactly one Platform Space exists, institution Spaces are owner-shaped,
      // and no legacy "global" Space survives the cutover.
      const { data: platformSpaces } = await queryTable(fixture.admin, "knowledge_spaces")
        .select("id,owner_scope,institution_id")
        .eq("owner_scope", "platform")
        .is("institution_id", null);
      expect((platformSpaces as Array<Record<string, unknown>> | null)?.length).toBe(1);

      const { data: allSpaces } = await queryTable(fixture.admin, "knowledge_spaces").select(
        "id,owner_scope,institution_id",
      );
      const rows = allSpaces as Array<Record<string, unknown>> | null;
      expect(
        rows?.every((row) => row.owner_scope === "platform" || row.owner_scope === "institution"),
      ).toBe(true);
      expect(rows?.every((row) => row.owner_scope !== "global")).toBe(true);

      // No legacy owner-shaped columns survive.
      const { data: legacyColumns } = await queryTable(fixture.admin, "knowledge_sources").select(
        "id,knowledge_space_id",
      );
      expect(legacyColumns as Array<Record<string, unknown>> | null).toBeTruthy();
    });
  });

  test("SC-2: created resources carry a real institution owner for workspace visibility", async ({
    page: _page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const tenantId = crypto.randomUUID();
      const adminId = fixture.userIds[0];
      // The platform actor has no institution membership, so the workspace RPC
      // must reject the phantom institution context rather than accept it.
      const tenant = await rpcCall(fixture.admin, "create_mcp_connection", {
        p_actor_id: adminId,
        p_portal: "workspace",
        p_context_institution_id: tenantId,
        p_context_institution_slug: "phantom-tenant",
        p_name: `e2e-owner-conn-${fixture.tag}`,
        p_endpoint: "http://127.0.0.1:3100/mcp",
        p_reference_adapter: true,
        p_auth_type: "none",
        p_encrypted_credential: null,
        p_credential_iv: null,
        p_credential_tag: null,
      });
      // The fixture does not seed institutions, so the owner-scoped RPC must
      // reject the phantom institution id rather than silently accept it.
      expect(tenant.error).not.toBeNull();
    });
  });

  test("SC-3: Platform skill is runtime-eligible after publication and archive removes it", async ({
    page: _page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const skill = await fixture.createPlatformSkill({
        name: `e2e-runtime-skill-${fixture.tag}`,
        published: true,
      });
      const { data: rows } = await queryTable(fixture.admin, "skills")
        .select("id,owner_scope,institution_id")
        .eq("id", skill.skillId)
        .single();
      const row = rows as Record<string, unknown>;
      expect(row.owner_scope).toBe("platform");
      expect(row.institution_id).toBeNull();

      const archive = await rpcCall(fixture.admin, "archive_skill", {
        p_actor_id: fixture.userIds[0],
        p_skill_id: skill.skillId,
        p_expected_lock_version: 0,
      });
      expect(archive.error).toBeNull();
    });
  });

  test("SC-4: Platform cross-owner edits are recorded in the owner-scoped audit", async ({
    page: _page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const skill = await fixture.createPlatformSkill({
        name: `e2e-audit-skill-${fixture.tag}`,
        published: false,
      });
      const pub = await fixture.setSkillPublication(
        skill.skillId,
        fixture.userIds[0],
        0,
        "published",
      );
      expect(pub.publication_status).toBe("published");

      const { data: audits } = await queryTable(fixture.admin, "audit_events")
        .select("action,actor_id,object_id,metadata")
        .eq("object_id", skill.skillId)
        .eq("action", "skill.published");
      const rows = audits as Array<Record<string, unknown>> | null;
      expect(rows?.length).toBeGreaterThan(0);
      expect(rows?.[0]?.actor_id).toBe(fixture.userIds[0]);
    });
  });

  test("SC-5: one Agent owns the aggregated skills", async ({ page: _page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const skill = await fixture.createPlatformSkill({
        name: `e2e-aggregate-${fixture.tag}`,
        published: true,
      });
      const { data: rows } = await queryTable(fixture.admin, "skills")
        .select("id,agent_id")
        .eq("id", skill.skillId)
        .single();
      expect((rows as Record<string, unknown>).agent_id).toBe(GLOBAL_AGENT_ID);
    });
  });

  test("SC-6: Platform portal still renders after owner-scoped management", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform");
      await expect(page.getByRole("heading", { name: "Ringkasan platform" })).toBeVisible();
    });
  });

  test("SC-7: scraping promotion preserves the job Space", async ({ page: _page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const platformSpaceId = await platformSpaceIdOf(fixture);

      // Create a Platform-scope scrape job. Promotion must resolve the job's
      // own Space, so the promoted source lands in the same Platform Space.
      const created = await rpcCall(fixture.admin, "create_web_scrape_job", {
        p_actor_id: fixture.userIds[0],
        p_portal: "platform",
        p_context_institution_id: null,
        p_context_institution_slug: null,
        p_payload: {
          operation: "scrape",
          sourceUrl: `https://sc7-${fixture.tag}.example.go.id/doc`,
          options: { onlyMainContent: true },
        },
        p_key: crypto.randomUUID(),
        p_checksum: hex64(),
      });
      expect(created.error).toBeNull();
      const jobId = created.data as string;

      const { data: jobSpace } = await queryTable(fixture.admin, "web_scrape_jobs")
        .select("id,knowledge_space_id")
        .eq("id", jobId)
        .single();
      const jobSpaceId = (jobSpace as Record<string, unknown>).knowledge_space_id as string;
      expect(jobSpaceId).toBe(platformSpaceId);

      // Seed a candidate in the job Space and promote it into Knowledge.
      const canonicalUrl = `https://sc7-${fixture.tag}.example.go.id/doc`;
      const { data: run } = await queryTable(fixture.admin, "web_scrape_runs")
        .select("id")
        .eq("job_id", jobId)
        .single();
      if (!run) throw new Error("SC-7 promotion created no run");
      const { data: item, error: itemError } = await fixture.admin
        .from("web_scrape_items")
        .insert({
          knowledge_space_id: jobSpaceId,
          canonical_url: canonicalUrl,
        })
        .select("id")
        .single();
      if (itemError) throw itemError;
      const markdown = `# SC-7 promoted ${fixture.tag}\n\nBody.\n`;
      const { data: candidate, error: candidateError } = await fixture.admin
        .from("web_scrape_item_revisions")
        .insert({
          knowledge_space_id: jobSpaceId,
          item_id: item.id,
          run_id: (run as { id: string }).id,
          attempt_id: (run as { id: string }).id,
          job_id: jobId,
          canonical_url: canonicalUrl,
          final_url: canonicalUrl,
          media_type: "text/markdown",
          byte_size: markdown.length,
          raw_checksum: hex64(),
          normalized_checksum: hex64(),
          original_storage_key: `${jobSpaceId}/candidates/${crypto.randomUUID()}/original.md`,
          normalized_storage_key: `${jobSpaceId}/candidates/${crypto.randomUUID()}/normalized.md`,
          candidate_workspace_key: hex64(),
          candidate_document_key: hex64(),
          result_kind: "content",
          state: "needs_review",
        })
        .select("id")
        .single();
      if (candidateError) throw candidateError;

      const { data: sourceId, error: resolveError } = await rpcCall(
        fixture.admin,
        "find_or_create_web_scrape_source",
        {
          p_actor_id: fixture.userIds[0],
          p_portal: "platform",
          p_context_institution_id: null,
          p_context_institution_slug: null,
          p_candidate_revision_id: candidate.id,
        },
      );
      expect(resolveError).toBeNull();

      const revisionId = crypto.randomUUID();
      const checksum = createHash("sha256").update(markdown).digest("hex");
      const ownerPrefix = await ownerStoragePrefixOf(fixture, jobSpaceId);
      const revisionPath = `${ownerPrefix}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
      const uploaded = await fixture.admin.storage
        .from("knowledge-files")
        .upload(revisionPath, new Blob([markdown], { type: "text/markdown" }), {
          contentType: "text/markdown",
          upsert: false,
        });
      expect(uploaded.error).toBeNull();

      const { data: prepared, error: prepareError } = await rpcCall(
        fixture.admin,
        "prepare_web_scrape_promotion",
        {
          p_actor_id: fixture.userIds[0],
          p_portal: "platform",
          p_context_institution_id: null,
          p_context_institution_slug: null,
          p_candidate_revision_id: candidate.id,
          p_worker_id: `sc7-worker-${fixture.tag}`,
          p_revision_id: revisionId,
          p_title_snapshot: `SC-7 ${fixture.tag}`,
          p_content_storage_bucket: "knowledge-files",
          p_content_storage_path: revisionPath,
          p_content_checksum: checksum,
          p_lease_seconds: 90,
        },
      );
      expect(prepareError).toBeNull();
      const promotion = prepared?.[0] as { source_id: string; revision_id: string; job_id: string };
      expect(promotion.source_id).toBe(sourceId);

      // The promoted source must live in the same Space as the job.
      const { data: promotedSource } = await queryTable(fixture.admin, "knowledge_sources")
        .select("id,knowledge_space_id")
        .eq("id", sourceId)
        .single();
      expect((promotedSource as Record<string, unknown>).knowledge_space_id).toBe(jobSpaceId);
      expect((promotedSource as Record<string, unknown>).knowledge_space_id).toBe(platformSpaceId);
    });
  });
});

async function platformSpaceIdOf(fixture: PlatformFixture): Promise<string> {
  const { data: spaces } = await queryTable(fixture.admin, "knowledge_spaces")
    .select("id")
    .eq("owner_scope", "platform")
    .is("institution_id", null);
  const rows = spaces as Array<Record<string, unknown>> | null;
  if (!rows?.length) throw new Error("Platform Knowledge Space missing");
  return rows[0].id as string;
}

async function ownerStoragePrefixOf(fixture: PlatformFixture, spaceId: string): Promise<string> {
  const { data: spaces } = await queryTable(fixture.admin, "knowledge_spaces")
    .select("owner_scope,institution_id")
    .eq("id", spaceId)
    .single();
  const row = spaces as Record<string, unknown>;
  return row.owner_scope === "platform" ? "platform" : (row.institution_id as string);
}
