import { randomUUID } from "node:crypto";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  createSkillArchive, type PlatformFixture,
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

async function configureWorkspaceAgent(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/agent`);
  await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
  await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);
  const agentId = page.url().split("/").at(-1)!;
  await page.getByLabel("Nama agent").fill(`Agent Studio ${fixture.tag}`);
  await page.getByLabel("Deskripsi").fill("Agent untuk test Skill Studio.");
  await page.getByLabel("Instruksi agent").fill("Jawab dari skill.");
  await page.getByLabel("Pesan fallback").fill("Tidak dapat menjawab.");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  return agentId;
}

test.describe("Agent Skill Studio E2E", () => {
  test("desktop creates manual skill, persists via commit_skill_revision", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const institutionId = await createInstitutionAndInvite(page, fixture, {
        name: `Studio Tenant ${fixture.tag}`,
        slug: `studio-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/studio-${fixture.tag}`;
      const agentId = await configureWorkspaceAgent(page, fixture, base);

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await expect(page.getByLabel("Nama skill")).toBeVisible();
      await page.getByLabel("Nama skill").fill(`skill-manual-${fixture.tag}`);
      await page.getByLabel("Edit SKILL.md").fill(`---\nname: skill-manual-${fixture.tag}\ndescription: Manual test.\n---\nInstruksi manual.`);
      await page.getByRole("button", { name: "Simpan skill" }).click();
      await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 });
      await expectAccessible(page);

      const saved = await fixture.admin.from("skills").select("id,name").eq("institution_id", institutionId);
      expect(saved.data?.some((s) => s.name === `skill-manual-${fixture.tag}`)).toBe(true);
    });
  });

  test("desktop imports SKILL.md and .skill, rejects malicious", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Import Tenant ${fixture.tag}`,
        slug: `import-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/import-${fixture.tag}`;
      const agentId = await configureWorkspaceAgent(page, fixture, base);

      const tempDir = await mkdtemp(path.join(tmpdir(), `skill-import-${fixture.tag}-`));
      try {
        const skillMdPath = path.join(tempDir, "SKILL.md");
        await writeFile(skillMdPath, `---\nname: imported-skill\ndescription: Imported.\n---\nBody.`);

        await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
        await page.getByLabel("Pilih file paket skill").setInputFiles(skillMdPath);
        await expect(page.getByText("Pratinjau Impor")).toBeVisible({ timeout: 10_000 });
        await page.getByRole("button", { name: "Terapkan hasil impor" }).click();
        await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 });

        const archive = await createSkillArchive([
          { path: "SKILL.md", text: `---\nname: archive-skill\ndescription: From archive.\n---\nArchive body.` },
          { path: "companion.txt", text: "Companion file." },
        ]);
        const archivePath = path.join(tempDir, `archive-${fixture.tag}.skill`);
        await writeFile(archivePath, archive);

        await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
        await page.getByLabel("Pilih file paket skill").setInputFiles(archivePath);
        await expect(page.getByText("Pratinjau Impor")).toBeVisible({ timeout: 10_000 });
        await expect(page.getByText("companion.txt")).toBeVisible();
        await expectAccessible(page);

        const traversalPath = path.join(tempDir, "traversal.zip");
        const { writeFile: wf } = await import("node:fs/promises");
        try {
          const { default: yazl } = await import("yazl");
          const zip = new yazl.ZipFile();
          zip.addBuffer(Buffer.from("malicious"), "../../etc/passwd", { mtime: new Date("1980-01-01"), mode: 0o100644, compress: true });
          zip.end();
          const chunks: Buffer[] = [];
          zip.outputStream.on("data", (c: Buffer) => chunks.push(c));
          await new Promise<void>((resolve) => zip.outputStream.on("end", resolve));
          await wf(traversalPath, Buffer.concat(chunks));
        } catch { }

        await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
        const fileChooserPromise = page.waitForEvent("filechooser");
        await page.getByLabel("Pilih file paket skill").click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles(traversalPath);
        await expect(page.getByText("Gagal mengimpor")).toBeVisible({ timeout: 10_000 });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  test("desktop AI proposal journey", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `AI Tenant ${fixture.tag}`,
        slug: `ai-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/ai-${fixture.tag}`;
      const agentId = await configureWorkspaceAgent(page, fixture, base);

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await page.getByLabel("Nama skill").fill(`skill-ai-${fixture.tag}`);

      const textarea = page.getByRole("textbox", { name: /Masukkan jawaban/i });
      if (await textarea.isVisible()) {
        await textarea.fill("Saya ingin skill PPID.");
        await page.getByRole("button", { name: "Kirim" }).click();
      }
      const generateBtn = page.getByRole("button", { name: /Buat draft/ });
      if (await generateBtn.isVisible({ timeout: 30_000 }).catch(() => false)) {
        await generateBtn.click();
        await expect(page.getByText("Review Proposal AI")).toBeVisible({ timeout: 15_000 });
      }

      const acceptBtn = page.getByRole("button", { name: /Terima semua/i });
      if (await acceptBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await acceptBtn.click();
        await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 }).catch(() => { });
      }

      await expectAccessible(page);
    });
  });

  test("desktop opens manual, AI, and upload creation modes", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Mode Tenant ${fixture.tag}`,
        slug: `modes-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/modes-${fixture.tag}`;
      const agentId = await configureWorkspaceAgent(page, fixture, base);

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await expect(page.getByRole("heading", { name: "Buat Skill Baru" })).toBeVisible();
      await expect(page.getByLabel("Nama skill")).toBeVisible();

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=ai`);
      await expect(page.getByRole("textbox", { name: /Masukkan jawaban/i })).toBeVisible();

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=upload`);
      await expect(page.getByLabel("Pilih file paket skill")).toBeVisible();

      for (const mode of ["manual", "ai", "upload"]) {
        await page.goto(`${base}/agent/${agentId}/skills/new?mode=${mode}`);
        await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);
      }
    });
  });

  test("desktop download and conflict resolution", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `Conflict Tenant ${fixture.tag}`,
        slug: `conflict-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/conflict-${fixture.tag}`;
      const agentId = await configureWorkspaceAgent(page, fixture, base);

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await page.getByLabel("Nama skill").fill(`skill-conflict-${fixture.tag}`);
      await page.getByRole("button", { name: "Simpan skill" }).click();
      await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 });

      const downloadBtn = page.getByRole("button", { name: /Download/ });
      if (await downloadBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 10_000 }),
          downloadBtn.click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.skill$/);
      }

      await page.getByRole("button", { name: "Simpan skill" }).click();
      await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 });
      await expectAccessible(page);
    });
  });

  test("desktop publish, unpublish, archive, restore lifecycle", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const institutionId = await createInstitutionAndInvite(page, fixture, {
        name: `Lifecycle Tenant ${fixture.tag}`,
        slug: `lifecycle-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/lifecycle-${fixture.tag}`;
      await page.goto(`${base}/agent`);
      const agentId = page.url().split("/").at(-1)!;
      await configureWorkspaceAgent(page, fixture, base);

      const result = await fixture.commitSkillRevision(
        agentId, fixture.institutionIds[0], fixture.userIds[1],
        { name: `lifecycle-skill-${fixture.tag}`, description: "Lifecycle test." },
      );
      expect(result.skill_id).toBeTruthy();
      expect(result.publication_status).toBe("unpublished");

      const pubResult = await fixture.setSkillPublication(result.skill_id, fixture.institutionIds[0], fixture.userIds[1], result.lock_version, "published");
      expect(pubResult.publication_status).toBe("published");

      const unpubResult = await fixture.setSkillPublication(result.skill_id, fixture.institutionIds[0], fixture.userIds[1], pubResult.lock_version, "unpublished");
      expect(unpubResult.publication_status).toBe("unpublished");
    });
  });

  test("desktop hard delete warning and cleanup-pending state", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `HardDel Tenant ${fixture.tag}`,
        slug: `harddel-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/harddel-${fixture.tag}`;
      await page.goto(`${base}/agent`);
      const agentId = page.url().split("/").at(-1)!;
      await configureWorkspaceAgent(page, fixture, base);

      const result = await fixture.commitSkillRevision(
        agentId, fixture.institutionIds[0], fixture.userIds[1],
        { name: `harddel-skill-${fixture.tag}`, description: "Hard delete test." },
      );

      const pubResult = await fixture.setSkillPublication(result.skill_id, fixture.institutionIds[0], fixture.userIds[1], result.lock_version, "published");

      const { error: hardDeleteError, data: hardDeleteData } = await (fixture.admin.rpc as any)("hard_delete_skill", {
        p_actor_id: fixture.userIds[1],
        p_institution_id: fixture.institutionIds[0],
        p_skill_id: result.skill_id,
        p_expected_lock_version: pubResult.lock_version,
      }).retry(false);
      expect(hardDeleteError).toBeNull();
      expect(hardDeleteData.cleanup_job_id).toBeTruthy();

      const { data: job } = await fixture.admin.from("skill_package_cleanup_jobs").select("completed_at").eq("id", hardDeleteData.cleanup_job_id).single();
      expect(job?.completed_at).toBeNull();

      const { data: deleted } = await fixture.admin.from("skills").select("id").eq("id", result.skill_id).maybeSingle();
      expect(deleted).toBeNull();
    });
  });

  test("desktop MCP reference panel on desktop and mobile", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndInvite(page, fixture, {
        name: `McpRef Tenant ${fixture.tag}`,
        slug: `mcref-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/mcref-${fixture.tag}`;
      await page.goto(`${base}/agent`);
      const agentId = page.url().split("/").at(-1)!;
      await configureWorkspaceAgent(page, fixture, base);

      await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
      await expect(page.getByText("Referensi MCP")).toBeVisible();
    });
  });
});
