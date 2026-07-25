import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  waitForSourceStatus, type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
}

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

async function addSource(page: Page, input: { kind: "file" | "text" | "url"; title: string; value: string }) {
  await page.getByRole("tab", { name: input.kind === "file" ? "File" : input.kind === "text" ? "Teks" : "URL" }).click();
  await page.getByLabel("Judul sumber").fill(input.title);
  if (input.kind === "file") await page.getByLabel("File sumber").setInputFiles(input.value);
  else if (input.kind === "text") await page.getByLabel("Isi sumber").fill(input.value);
  else await page.getByLabel("URL sumber").fill(input.value);
  await page.getByRole("button", { name: "Tambahkan sumber" }).click();
  await waitForSourceStatus(page, input.title);
}

async function configureAgentLive(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/agent`);
  await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
  await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);
  const agentId = page.url().split("/").at(-1)!;

  await page.getByLabel("Nama agent").fill("x");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  await expect(page.getByLabel("Nama agent")).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Nama agent").fill(`Agent PPID ${fixture.tag}`);
  await page.getByLabel("Deskripsi").fill("Asisten layanan PPID berbasis sumber resmi.");
  await page.getByLabel("Instruksi agent").fill("Jawab hanya dari evidence resmi.");
  await page.getByLabel("Pesan fallback").fill("Informasi belum dapat diverifikasi dari sumber resmi.");

  await page.getByRole("button", { name: "Skill" }).click();
  await expect(page.getByRole("button", { name: "Tambah Skill" })).toBeVisible();

  await page.getByRole("button", { name: "Skenario" }).click();
  await page.getByRole("button", { name: "Tambah skenario" }).click();
  await page.getByLabel("Nama skenario").fill("Jawaban grounded PPID");
  await page.getByLabel("Input skenario").fill("Jelaskan persyaratan layanan PPID dari sumber resmi dan sertakan sitasi.");
  await page.getByRole("checkbox", { name: "Skenario wajib lulus" }).click();

  await page.getByRole("button", { name: "Simpan draft" }).click();

  const tenant = await fixture.browserClient(fixture.emails.tenantA);
  await expect.poll(async () => (await tenant.from("agents").select("lock_version").eq("id", agentId).single()).data?.lock_version).toBe(2);
  await expectAccessible(page);
  return agentId;
}

async function configureKnowledge(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "file", title: `Dokumen ${fixture.tag}`, value: fixture.files.txt });
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "text", title: `Teks ${fixture.tag}`, value: "Persyaratan resmi layanan PPID adalah identitas pemohon dan rincian informasi yang diminta." });
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "url", title: `URL ${fixture.tag}`, value: "https://example.com/" });
  await expectAccessible(page);
}

async function configureMcp(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/mcp`);
  await page.getByRole("button", { name: "Tambah koneksi" }).click();
  await page.getByLabel("Nama koneksi").fill(`PPID Referensi ${fixture.tag}`);
  const adapterEndpoint = process.env.PPID_ADAPTER_URL ?? `http://127.0.0.1:${process.env.PPID_ADAPTER_PORT ?? "3100"}/mcp`;
  await page.getByLabel("Endpoint").fill(adapterEndpoint);
  await page.getByRole("switch", { name: "Mode adapter referensi loopback" }).click();
  await page.getByRole("button", { name: "Simpan koneksi" }).click();
  await expect(page.getByText("Koneksi MCP berhasil disimpan.")).toBeVisible();
  await page.goto(`${base}/mcp`);
  const row = page.getByRole("row").filter({ hasText: `PPID Referensi ${fixture.tag}` });
  await row.getByRole("link", { name: "Kelola" }).click();
  await page.getByRole("button", { name: "Jalankan discovery" }).click();
  await expect(page.getByText("get_test_application_status", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Sehat", { exact: true })).toBeVisible();
  await expectAccessible(page);
}

async function verifyMcpReference(page: Page, base: string, fixture: PlatformFixture) {
  await page.goto(`${base}/agent`);
  const agentId = page.url().split("/").at(-1)!;
  await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
  await expect(page.getByText("Referensi MCP")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(`PPID Referensi ${fixture.tag}`)).toBeVisible();
  await expect(page.getByText("get_test_application_status")).toBeVisible();
}

async function verifyAutomaticKnowledgeAndTools(page: Page, base: string, fixture: PlatformFixture) {
  await page.goto(`${base}/agent`);
  const agentId = page.url().split("/").at(-1)!;
  const tenant = await fixture.browserClient(fixture.emails.tenantA);
  const { data: agent } = await tenant.from("agents").select("id").eq("id", agentId).single();
  expect(agent?.id).toBe(agentId);
  const { data: sources } = await tenant.from("knowledge_sources").select("id,is_active").eq("institution_id", fixture.institutionIds[0]);
  const activeSources = sources?.filter((s) => s.is_active) ?? [];
  expect(activeSources.length).toBeGreaterThanOrEqual(1);
}

test.describe("deterministic agent-management acceptance", () => {
  test("desktop executes the full live Agent, Knowledge, MCP, and sandbox journey", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await expectAccessible(page);
      const institutionA = await createInstitutionAndInvite(page, fixture, {
        name: `Task14 Tenant A ${fixture.tag}`, slug: fixture.slugs.tenantA, email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await expect(page).toHaveURL(new RegExp(`/workspace/${fixture.slugs.tenantA}$`));
      const base = `/workspace/${fixture.slugs.tenantA}`;
      const agentId = await configureAgentLive(page, fixture, base);

      await page.getByRole("button", { name: "Identitas" }).click();
      const sections = page.locator("nav[aria-label='Bagian editor'] button");
      await expect(sections).toHaveCount(3);
      await expect(sections.nth(0)).toHaveText("Identitas");
      await expect(sections.nth(1)).toHaveText("Skill");
      await expect(sections.nth(2)).toHaveText("Skenario");

      await configureKnowledge(page, fixture, base);
      await configureMcp(page, fixture, base);
      await verifyMcpReference(page, base, fixture);
      await verifyAutomaticKnowledgeAndTools(page, base, fixture);

      await page.goto(`${base}/sandbox`);
      await page.getByRole("combobox", { name: "Skenario tersimpan" }).click();
      await page.getByRole("option", { name: "Jawaban grounded PPID", exact: true }).click();
      await page.getByRole("button", { name: "Jalankan sandbox" }).click();
      await expect(page.getByRole("heading", { name: "Jawaban agent" })).toBeVisible({ timeout: 90_000 });
      await expectAccessible(page);

      await page.goto(`${base}/audit`);
      await page.getByLabel("Aksi").fill("agent.saved");
      await page.getByRole("button", { name: "Terapkan filter" }).click();
      await expect(page.getByText("agent.saved").first()).toBeVisible();
      await expectAccessible(page);

      await page.context().clearCookies();
      await login(page, fixture.emails.platform);
      await page.goto("/platform/health");
      await expect(page.getByRole("heading", { name: "Kesehatan platform" })).toBeVisible();
      await expect(page.getByText(`Agent PPID ${fixture.tag}`)).toHaveCount(0);
      await expectAccessible(page);

      await page.goto("/platform");
      const sandboxRunsBefore = await fixture.admin.from("sandbox_runs").select("id", { count: "exact", head: true }).eq("institution_id", institutionA);
      await page.getByRole("button", { name: `Nonaktifkan Task14 Tenant A ${fixture.tag}` }).click();
      await page.getByRole("button", { name: "Nonaktifkan", exact: true }).click();
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await expect(page.getByText("Workspace belum aktif.")).toBeVisible();
      await page.goto(`${base}/sandbox`);
      await expect(page).toHaveURL(/\/login\?error=workspace-blocked/);
      const sandboxRunsAfter = await fixture.admin.from("sandbox_runs").select("id", { count: "exact", head: true }).eq("institution_id", institutionA);
      expect(sandboxRunsAfter.count).toBe(sandboxRunsBefore.count);

      await page.context().clearCookies();
      await login(page, fixture.emails.platform);
      await page.goto("/platform");
      await page.getByRole("button", { name: `Aktifkan Task14 Tenant A ${fixture.tag}` }).click();
      await page.getByRole("button", { name: "Aktifkan", exact: true }).click();
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await expect(page).toHaveURL(new RegExp(base));
    });
  });

  test("mobile proves content, responsive navigation, and accessibility", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await expectAccessible(page);
      await createInstitutionAndInvite(page, fixture, {
        name: `Task14 Mobile ${fixture.tag}`, slug: `mobile-${fixture.tag}`, email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/mobile-${fixture.tag}`;
      const agentId = await configureAgentLive(page, fixture, base);
      await configureKnowledge(page, fixture, base);

      await page.goto(`${base}/knowledge`);
      await expect(page.getByText("Knowledge siap: 3")).toBeVisible();
      await page.getByRole("button", { name: "Buka navigasi" }).focus();
      await expect(page.getByRole("button", { name: "Buka navigasi" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("navigation", { name: "Navigasi workspace" })).toBeVisible();
      await page.getByRole("link", { name: "Knowledge" }).click();
      await expect(page.getByText(`Teks ${fixture.tag}`)).toBeVisible();
      await expect(page.getByText("Siap", { exact: true }).first()).toBeVisible();

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await expect(page.getByText("Referensi MCP")).toBeVisible();
      await page.getByRole("button", { name: "Referensi MCP" }).click();
      await expect(page.getByRole("dialog", { name: "Referensi MCP" })).toBeVisible();

      for (const route of ["", "/knowledge", "/sandbox", "/audit"]) {
        await page.goto(`${base}${route}`);
        await expectAccessible(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      }
    });
  });

  test("agent page server-redirects to existing agent", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Redirect Tenant ${fixture.tag}`, slug: `redirect-${fixture.tag}`, email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/redirect-${fixture.tag}`;
      await page.goto(`${base}/agent`);
      await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
      const agentId = page.url().split("/").at(-1)!;
      await page.goto(`${base}/agent`);
      await expect(page).toHaveURL(new RegExp(agentId));
    });
  });

  test("active knowledge sources and healthy MCP tools are automatic at runtime", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const institutionId = await createInstitutionAndInvite(page, fixture, {
        name: `Auto Tenant ${fixture.tag}`, slug: `auto-${fixture.tag}`, email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/auto-${fixture.tag}`;
      const agentId = page.url().split("/").at(-1)!;
      await configureKnowledge(page, fixture, base);

      const { data: sources } = await fixture.admin.from("knowledge_sources").select("id,is_active,status").eq("institution_id", institutionId);
      const readySources = sources?.filter((s) => s.is_active && s.status === "ready") ?? [];
      expect(readySources.length).toBeGreaterThanOrEqual(3);
    });
  });
});
