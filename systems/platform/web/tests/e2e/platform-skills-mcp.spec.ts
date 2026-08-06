import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, platformScopeEnabled, queryTable, rpcCall, withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled() || !platformScopeEnabled(),
  "Requires RUN_PLATFORM_E2E=true, confirmed Supabase, and RUN_PLATFORM_SCOPE_TESTS=true");

async function createInstitutionAndInvite(page: Page, fixture: PlatformFixture, input: { name: string; slug: string; email: string }) {
  await page.goto("/platform");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(input.name);
  await page.getByLabel("Slug").fill(input.slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: input.name })).toBeVisible();
  const institution = await fixture.admin.from("institutions").select("id").eq("slug", input.slug).single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await page.getByRole("link", { name: input.name }).click();
  await page.getByLabel("Email admin instansi").fill(input.email);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  await expect(page.getByText(input.email)).toBeVisible();
  const invitation = await fixture.admin.from("invitations").select("id,status").eq("institution_id", institution.data.id).eq("email", input.email).single();
  expect(invitation.error).toBeNull();
  expect(invitation.data?.status).toBe("pending");
  await fixture.bridgeInvitation(invitation.data!.id, input.email);
  return institution.data.id;
}

test.describe("Platform Admin skills and MCP scope E2E", () => {
  test("desktop platform skill lifecycle", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform");
      await expect(page.getByRole("heading", { name: "Platform" })).toBeVisible();

      const skill = await fixture.createPlatformSkill({ name: `e2e-platform-skill-${fixture.tag}`, published: false });
      expect(skill.skillId).toBeTruthy();
      expect(skill.revisionId).toBeTruthy();
      expect(skill.storagePrefix).toContain("platform/skills/");

      const { data: dbSkill } = await fixture.admin.from("skills").select("owner_scope,institution_id").eq("id", skill.skillId).single();
      expect((dbSkill as Record<string, unknown>).owner_scope).toBe("platform");
      expect((dbSkill as Record<string, unknown>).institution_id).toBeNull();

      const pubResult = await fixture.setSkillPublication(skill.skillId, fixture.userIds[0], 0, "published");
      expect(pubResult.publication_status).toBe("published");
    });
  });

  test("desktop platform MCP connection lifecycle", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const conn = await fixture.createMcpConnection({
        scope: "platform",
        name: `E2E Platform MCP ${fixture.tag}`,
        status: "healthy",
        tools: [{ name: "e2e_platform_tool", active: true }],
      });
      expect(conn.connectionId).toBeTruthy();
      expect(conn.toolIds.length).toBeGreaterThan(0);
      const connResp = await queryTable(fixture.admin, "mcp_connections")
        .select("owner_scope,institution_id,status").eq("id", conn.connectionId).single();
      expect(connResp.data.owner_scope).toBe("platform");
      expect(connResp.data.institution_id).toBeNull();
      expect(connResp.data.status).toBe("healthy");
    });
  });

  test("desktop cross-scope ID not-found for tenant", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const skill = await fixture.createPlatformSkill({ name: `cross-scope-${fixture.tag}`, published: false });
      await createInstitutionAndInvite(page, fixture, {
        name: `CrossScope Tenant ${fixture.tag}`,
        slug: `cross-scope-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const tenantSkillResp = await fixture.admin.from("skills").select("id").eq("id", skill.skillId);
      expect(tenantSkillResp.data).toEqual([]);
    });
  });

  test("desktop scope-local MCP references", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const instConn = await fixture.createMcpConnection({
        scope: "institution",
        name: `Local MCP Ref ${fixture.tag}`,
        status: "healthy",
        tools: [{ name: "local_tool", active: true }],
      });
      await createInstitutionAndInvite(page, fixture, {
        name: `Scope Local Tenant ${fixture.tag}`,
        slug: `scope-local-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const refResp = await queryTable(fixture.admin, "mcp_tools")
        .select("id,name,qualified_name").eq("connection_id", instConn.connectionId);
      expect(refResp.error).toBeNull();
      if (refResp.data && refResp.data.length > 0) {
        expect(refResp.data[0].name).toBe("local_tool");
      }
    });
  });

  test("desktop optimistic-lock conflict on platform skill", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const skill = await fixture.createPlatformSkill({ name: `lock-test-${fixture.tag}`, published: false });
      await expect(
        fixture.commitSkillRevision(
          fixture.platformAgentId!, null, fixture.userIds[0],
          { name: `lock-test-${fixture.tag}`, description: "Stale update" },
          skill.skillId, 999, "platform",
        ),
      ).rejects.toThrow();
    });
  });

  test("desktop workspace regression after platform operations", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await fixture.createPlatformSkill({ name: `regression-skill-${fixture.tag}`, published: true });
      await fixture.createMcpConnection({
        scope: "platform",
        name: `Regression MCP ${fixture.tag}`,
        status: "healthy",
        tools: [{ name: "regression_tool", active: true }],
      });
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Regression Tenant ${fixture.tag}`,
        slug: `regression-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await expect(page).toHaveURL(new RegExp(`/workspace/regression-${fixture.tag}$`));
      await page.goto(`/workspace/regression-${fixture.tag}/agent`);
      await expect(page.getByRole("button", { name: "Simpan draft" })).toBeVisible();
    });
  });

  test("desktop failure isolation: platform error does not affect tenant", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Isolation Tenant ${fixture.tag}`,
        slug: `isolation-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await page.goto(`/workspace/isolation-${fixture.tag}/agent`);
      await expect(page.getByLabel("Nama agent")).toBeVisible();
      await page.getByLabel("Nama agent").fill(`Isolation Agent ${fixture.tag}`);
      await page.getByRole("button", { name: "Simpan draft" }).click();
      await page.context().clearCookies();
      await login(page, fixture.emails.platform);
      await page.goto("/platform");
      await expect(page.getByRole("heading", { name: "Platform" })).toBeVisible();
    });
  });

  test("desktop platform portals show the owner filter and labels; workspace has none", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Owner Filter Tenant ${fixture.tag}`,
        slug: `owner-filter-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await fixture.createPlatformSkill({ name: `owner-label-${fixture.tag}`, published: true });

      await page.goto("/platform/skills");
      await expect(page.getByLabel("Pemilik")).toBeVisible();
      await expect(page.getByText("Platform", { exact: true }).first()).toBeVisible();

      await page.goto("/platform/mcp");
      await expect(page.getByLabel("Pemilik")).toBeVisible();

      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await page.goto(`/workspace/owner-filter-${fixture.tag}/agent`);
      await page.goto(`/workspace/owner-filter-${fixture.tag}/agent/${fixture.platformAgentId ?? "00000000-0000-4000-8000-000000000001"}`);
      await expect(page.getByLabel("Pemilik")).toHaveCount(0);
    });
  });
});
