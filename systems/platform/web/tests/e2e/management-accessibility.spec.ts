import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe("management accessibility", () => {
  const routes = [
    "/platform",
    "/platform/health",
    "/platform/skills",
    "/platform/audit",
  ];

  for (const route of routes) {
    test(`${route} has no critical or serious axe violations`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const scan = await new AxeBuilder({ page }).analyze();
      expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
    });
  }

  test("skip link is first focusable element", async ({ page }) => {
    await page.goto("/platform");
    await page.keyboard.press("Tab");
    await expect(page.locator(".management-skip-link")).toBeFocused();
  });
});

test.describe("Skill Creator accessibility E2E", () => {
  test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

  test("platform create has no critical or serious axe violations", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const scan = await new AxeBuilder({ page }).analyze();
      expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
    });
  });

  test("workspace create has no critical or serious axe violations", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const institutionId = await createInstitutionAndInvite(page, fixture, {
        name: `Creator Axe ${fixture.tag}`,
        slug: `creator-axe-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/creator-axe-${fixture.tag}`;
      await page.goto(`${base}/agent`);
      const agentId = page.url().split("/").at(-1)!;
      await page.getByLabel("Nama agent").fill(`Creator Axe Agent ${fixture.tag}`);
      await page.getByLabel("Deskripsi").fill("Agent untuk uji aksesibilitas Creator.");
      await page.getByLabel("Instruksi agent").fill("Jawab dari skill.");
      await page.getByLabel("Pesan fallback").fill("Tidak dapat menjawab.");
      await page.getByRole("button", { name: "Simpan draft" }).click();

      await page.goto(`${base}/agent/${agentId}/skills/new`);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const scan = await new AxeBuilder({ page }).analyze();
      expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
      expect(institutionId).toBeTruthy();
    });
  });

  test("desktop keyboard mode switch, send, and Shift+Enter newline", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      // Mode switch is fully keyboard operable.
      const autopilot = page.getByRole("radio", { name: "Otopilot" });
      await autopilot.focus();
      await page.keyboard.press("Space");
      await expect(autopilot).toBeChecked();
      const collaborative = page.getByRole("radio", { name: "Kolaboratif" });
      await collaborative.focus();
      await page.keyboard.press("Space");
      await expect(collaborative).toBeChecked();

      // Shift+Enter inserts a newline; Enter sends the instruction.
      const composer = page.getByLabel("Instruksi untuk AI");
      await composer.focus();
      await composer.pressSequentially("baris satu");
      await page.keyboard.press("Shift+Enter");
      await composer.pressSequentially("baris dua");
      await expect(composer).toHaveValue("baris satu\nbaris dua");
      await page.keyboard.press("Enter");
      await expect(page.getByText("baris satu\nbaris dua")).toBeVisible({ timeout: 30_000 });
    });
  });

  test("desktop keyboard-only stop, drawer, file selection, save, and publish", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      const token = randomUUID();
      const composer = page.getByLabel("Instruksi untuk AI");
      await composer.focus();
      await composer.pressSequentially(`E2E_STOP ${token} buat skill`);
      await page.keyboard.press("Enter");
      await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 60_000 });

      // Keyboard stop during the held next request.
      const stop = page.getByRole("button", { name: "Hentikan AI" });
      await stop.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Dihentikan", { exact: true })).toBeVisible({ timeout: 15_000 });

      // Drawer navigation and file selection via keyboard.
      const editorManual = page.getByRole("button", { name: "Editor manual" });
      await editorManual.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeVisible();

      const editor = page.getByLabel("Edit SKILL.md");
      await editor.focus();
      await editor.pressSequentially("\nDitinjau lewat keyboard.");
      const close = page.getByRole("button", { name: "Close" });
      await close.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeHidden();

      // Save and publish via keyboard.
      const save = page.getByRole("button", { name: "Simpan", exact: true });
      await save.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });

      const publish = page.getByRole("button", { name: "Publikasikan" });
      await publish.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Dipublikasikan")).toBeVisible({ timeout: 20_000 });
    });
  });

  test("desktop keyboard-only retry after provider failure", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const skillId = await seedSavedPlatformSkill(page, fixture, `keyboard-retry-${fixture.tag}`);
      await page.goto(`/platform/skills/${skillId}`);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      const token = randomUUID();
      const composer = page.getByLabel("Instruksi untuk AI");
      await composer.focus();
      await composer.pressSequentially(`E2E_PROVIDER_RETRY ${token} buat skill`);
      await page.keyboard.press("Enter");
      await expect(page.getByText("Gagal menghubungi provider model.")).toBeVisible({ timeout: 60_000 });

      const retry = page.getByRole("button", { name: "Coba lagi" });
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Draft siap setelah retry.")).toBeVisible({ timeout: 60_000 });
    });
  });

  test("desktop blocking question and error receive focus", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      // The blocking question raised by the workflow is focused.
      await expect(page.locator("[data-waiting-question]")).toBeFocused({ timeout: 30_000 });

      const token = randomUUID();
      const composer = page.getByLabel("Instruksi untuk AI");
      await composer.focus();
      await composer.pressSequentially(`E2E_PROVIDER_RETRY ${token} buat skill`);
      await page.keyboard.press("Enter");
      await expect(page.getByText("Gagal menghubungi provider model.")).toBeVisible({ timeout: 60_000 });

      // The error summary receives focus.
      await expect(page.locator("[data-creator-error]")).toBeFocused({ timeout: 15_000 });
    });
  });

  test("desktop reduced motion disables the running status animation", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      const token = randomUUID();
      const composer = page.getByLabel("Instruksi untuk AI");
      await composer.focus();
      await composer.pressSequentially(`E2E_STOP ${token} buat skill`);
      await page.keyboard.press("Enter");

      const spinner = page.locator(".animate-spin");
      await expect(spinner).toBeVisible({ timeout: 60_000 });
      const animationName = await spinner.evaluate((element) =>
        getComputedStyle(element).animationName,
      );
      expect(animationName).toBe("none");
    });
  });
});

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

async function seedSavedPlatformSkill(page: Page, fixture: PlatformFixture, name: string): Promise<string> {
  await page.goto("/platform/skills/new");
  await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
  await page.getByRole("button", { name: "Editor manual" }).click();
  const editor = page.getByLabel("Edit SKILL.md");
  await expect(editor).toBeVisible();
  await editor.fill(`---\nname: ${name}\ndescription: Recovery test.\n---\nInstruksi awal.\n`);
  await page.getByRole("button", { name: "Simpan", exact: true }).click();
  await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Close" }).click();
  const { data } = await fixture.admin.from("skills").select("id").eq("name", name).single();
  expect(data?.id).toBeTruthy();
  return data!.id;
}
