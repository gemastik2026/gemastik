import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

const FORBIDDEN_PATH_PARTS = ["/session", "/transcript", "/iteration", "/skill-evaluations"];

function trackRequestPaths(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    try { paths.push(new URL(request.url()).pathname); } catch { }
  });
  return paths;
}

function expectNoLegacyEndpoints(paths: string[]) {
  const hits = paths.filter((path) =>
    FORBIDDEN_PATH_PARTS.some((part) => path.includes(part)),
  );
  expect(hits).toEqual([]);
}

async function openPlatformCreate(page: Page) {
  await page.goto("/platform/skills/new");
  await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
}

async function sendInstruction(page: Page, instruction: string) {
  const composer = page.getByLabel("Instruksi untuk AI");
  await expect(composer).toBeEnabled();
  await composer.fill(instruction);
  await composer.press("Enter");
}

async function sendCollaborative(page: Page): Promise<string> {
  const token = randomUUID();
  await sendInstruction(page, `E2E_COLLABORATIVE ${token} buat skill permohonan PPID`);
  await expect(
    page.getByText("Apakah Anda ingin saya melanjutkan penyusunan draft paket?"),
  ).toBeVisible({ timeout: 60_000 });
  await sendInstruction(page, "Ya");
  return token;
}

async function expectCreatorCardsInOrder(page: Page) {
  await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Kasus uji ditetapkan")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Hasil validasi paket")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Hasil evaluasi kandidat vs baseline")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 60_000 });
}

test.describe("Skill Creator workspace E2E", () => {
  test("desktop collaborative create, save, and publish", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      await login(page, fixture.emails.platform);

      await openPlatformCreate(page);
      const token = await sendCollaborative(page);
      await expectCreatorCardsInOrder(page);

      await page.getByRole("button", { name: "Lihat hasil" }).first().click();
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeVisible();
      await expect(page.getByText("sop.md")).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeHidden();

      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });

      await page.getByRole("button", { name: "Publikasikan" }).click();
      await expect(page.getByText("Dipublikasikan")).toBeVisible({ timeout: 20_000 });

      const name = `ppid-${token.slice(0, 8)}`;
      const { data: skillRow } = await fixture.admin.from("skills")
        .select("id")
        .eq("name", name)
        .single();
      expect(skillRow?.id).toBeTruthy();
      const published = await fixture.readPublishedRuntimeSkill(skillRow!.id);
      expect(published.publication_status).toBe("published");
      expect(published.system_role).toBeNull();
      expect(published.archived_at).toBeNull();

      expectNoLegacyEndpoints(paths);
    });
  });

  test("desktop autopilot evaluates repeatedly without persisting", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      await login(page, fixture.emails.platform);

      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_AUTOPILOT ${token} buat skill permohonan PPID`);

      // The composer stays enabled while Otopilot drives the loop.
      await expect(page.getByLabel("Instruksi untuk AI")).toBeEnabled();
      await expect(page.getByText("Asumsi: paket akan memuat satu entrypoint SKILL.md."))
        .toBeVisible({ timeout: 60_000 });

      // Four evaluation results and three file updates cross several iteration
      // boundaries without any Creator-imposed maximum.
      await expect(page.getByText("Hasil evaluasi kandidat vs baseline")).toHaveCount(4, { timeout: 180_000 });
      await expect(page.getByText("AI memperbarui paket Skill")).toHaveCount(3);
      await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 60_000 });

      // Otopilot must not write any Skill row: only the admin can save.
      const name = `auto-${token.slice(0, 8)}`;
      const { data } = await fixture.admin.from("skills").select("id").eq("name", name).maybeSingle();
      expect(data).toBeNull();

      expectNoLegacyEndpoints(paths);
    });
  });

  test("desktop published edit saves without warning and updates the runtime row", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      await login(page, fixture.emails.platform);

      // Seed and publish a real Skill through the UI so bytes exist in Storage.
      await openPlatformCreate(page);
      await page.getByRole("button", { name: "Editor manual" }).click();
      const editor = page.getByLabel("Edit SKILL.md");
      await expect(editor).toBeVisible();
      const seedName = `creator-pub-${fixture.tag}`;
      await editor.fill(`---\nname: ${seedName}\ndescription: Diedit oleh Creator.\n---\nInstruksi awal.\n`);
      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
      await page.getByRole("button", { name: "Publikasikan" }).click();
      await expect(page.getByText("Dipublikasikan")).toBeVisible({ timeout: 20_000 });

      const { data: seeded } = await fixture.admin.from("skills")
        .select("id,package_revision_id")
        .eq("name", seedName)
        .single();
      expect(seeded?.id).toBeTruthy();

      // Open the published Skill for a Creator edit.
      await page.goto(`/platform/skills/${seeded!.id}`);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      const token = randomUUID();
      await sendInstruction(page, `E2E_INTERRUPT ${token} perbaiki instruksi`);
      await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 120_000 });

      // Save without a warning modal: published Skill save is a normal revision.
      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("Konflik penyimpanan")).toHaveCount(0);
      await expect(page.getByText("Skill belum tersimpan")).toHaveCount(0);

      const published = await fixture.readPublishedRuntimeSkill(seeded!.id);
      expect(published.package_revision_id).not.toBe(seeded!.package_revision_id);
      expect(published.instructions).toContain("Jawab ringkas dan faktual.");
      // The row above is what loadLiveGovAgent consumes on the next Gov-Agent
      // turn; the direct loadLiveGovAgent assertion is retained in
      // tests/integration/skill-creator-lifecycle.test.ts (Task 12).

      expectNoLegacyEndpoints(paths);
    });
  });

  test("desktop queued interruption applies the admin correction", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      const boundaryInstructions: string[] = [];
      page.on("request", (request) => {
        if (!request.url().includes("/api/skill-creator/run")) return;
        const data = request.postDataJSON() as { boundaryInstruction?: string | null } | null;
        if (data?.boundaryInstruction) boundaryInstructions.push(data.boundaryInstruction);
      });

      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_INTERRUPT ${token} buat skill`);
      await sendInstruction(page, "Gunakan format YYYY-MM-DD untuk tanggal");

      await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 60_000 });

      expect(boundaryInstructions.some((instruction) =>
        instruction.includes("YYYY-MM-DD"),
      )).toBe(true);

      await page.getByRole("button", { name: "Lihat hasil" }).first().click();
      await expect(page.getByText("Gunakan format YYYY-MM-DD untuk tanggal")).toBeVisible();

      expectNoLegacyEndpoints(paths);
    });
  });

  test("desktop stop retains the stable file and continues manually", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      await login(page, fixture.emails.platform);

      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_STOP ${token} buat skill`);
      await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 60_000 });

      // The next chat request is held by the fixture; stop it mid-flight.
      await page.getByRole("button", { name: "Hentikan AI" }).click();
      await expect(page.getByText("Dihentikan", { exact: true })).toBeVisible({ timeout: 15_000 });

      // The last stable snapshot is retained in the browser.
      await page.getByRole("button", { name: "Editor manual" }).click();
      const editor = page.getByLabel("Edit SKILL.md");
      await expect(editor).toBeVisible();
      await expect(editor).toHaveValue(new RegExp(`stop-${token.slice(0, 8)}`));

      await editor.fill(`---\nname: stop-${token.slice(0, 8)}\ndescription: Dilanjutkan manual.\n---\nInstruksi manual.\n`);
      await page.getByRole("button", { name: "Validasi" }).click();
      await expect(page.getByText("Tidak ada error validasi.")).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });

      expectNoLegacyEndpoints(paths);
    });
  });

  test("desktop workflow pinning keeps the pinned revision across workflow saves", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      const browser = page.context().browser()!;
      const original = await fixture.admin.from("skills")
        .select("package_revision_id,publication_status,archived_at")
        .eq("system_role", "skill_creator_workflow")
        .single();
      expect(original.error).toBeNull();
      const originalState = original.data!;

      try {
        const { data: workflow } = await fixture.admin.from("skills")
          .select("id")
          .eq("system_role", "skill_creator_workflow")
          .single();
        expect(workflow?.id).toBeTruthy();
        const workflowSkillId = workflow!.id;

        // Second platform-admin context seeds the old marker into the workflow.
        const contextB = await browser.newContext();
        const pageB = await contextB.newPage();
        try {
          await login(pageB, fixture.emails.platform);
          await pageB.goto(`/platform/skills/${workflowSkillId}`);
          await expect(pageB.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
          await pageB.getByRole("button", { name: "Editor manual" }).click();
          const editorB = pageB.getByLabel("Edit SKILL.md");
          await expect(editorB).toBeVisible();
          const currentB = await editorB.inputValue();
          await editorB.fill(`${currentB}\nE2E_WORKFLOW_MARKER_OLD_${fixture.tag}\n`);
          await pageB.getByRole("button", { name: "Simpan", exact: true }).click();
          await expect(pageB.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
        } finally {
          await contextB.close();
        }

        // Session A pins the revision that now carries the old marker.
        await login(page, fixture.emails.platform);
        await openPlatformCreate(page);
        await sendInstruction(page, `E2E_WORKFLOW_PIN ${randomUUID()} mulai`);
        await expect(
          page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_OLD_${fixture.tag}`),
        ).toBeVisible({ timeout: 60_000 });

        // A second platform-admin context saves a new workflow revision.
        const contextC = await browser.newContext();
        const pageC = await contextC.newPage();
        try {
          await login(pageC, fixture.emails.platform);
          await pageC.goto(`/platform/skills/${workflowSkillId}`);
          await expect(pageC.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
          await pageC.getByRole("button", { name: "Editor manual" }).click();
          const editorC = pageC.getByLabel("Edit SKILL.md");
          await expect(editorC).toBeVisible();
          const currentC = await editorC.inputValue();
          await editorC.fill(`${currentC}\nE2E_WORKFLOW_MARKER_NEW_${fixture.tag}\n`);
          await pageC.getByRole("button", { name: "Simpan", exact: true }).click();
          await expect(pageC.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
        } finally {
          await contextC.close();
        }

        // The running session keeps the old pinned marker.
        await sendInstruction(page, "Lanjutkan");
        await expect(
          page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_OLD_${fixture.tag}`),
        ).toHaveCount(2);

        // A new session after reload uses the newest active revision marker.
        await page.reload();
        await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
        await sendInstruction(page, `E2E_WORKFLOW_PIN ${randomUUID()} mulai lagi`);
        await expect(
          page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_NEW_${fixture.tag}`),
        ).toBeVisible({ timeout: 60_000 });

        expectNoLegacyEndpoints(paths);
      } finally {
        await fixture.admin.from("skills")
          .update({
            package_revision_id: originalState.package_revision_id,
            publication_status: originalState.publication_status,
            archived_at: originalState.archived_at,
          })
          .eq("system_role", "skill_creator_workflow");
      }
    });
  });

  test("desktop reload discards unsaved Creator session state", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const paths = trackRequestPaths(page);
      await login(page, fixture.emails.platform);

      await openPlatformCreate(page);
      const token = await sendCollaborative(page);
      await expectCreatorCardsInOrder(page);

      await page.reload();
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();

      await expect(page.getByText("AI memperbarui paket Skill")).toHaveCount(0);
      await expect(page.getByText("Hasil evaluasi kandidat vs baseline")).toHaveCount(0);
      await expect(page.getByText("Apakah Anda ingin saya melanjutkan penyusunan draft paket?")).toHaveCount(0);

      // The reloaded draft is the server-saved starting package, not the
      // unsaved AI working tree.
      await page.getByRole("button", { name: "Editor manual" }).click();
      await expect(page.getByLabel("Edit SKILL.md")).toHaveValue(/name: skill-baru/);

      const name = `ppid-${token.slice(0, 8)}`;
      const { data } = await fixture.admin.from("skills").select("id").eq("name", name).maybeSingle();
      expect(data).toBeNull();

      expectNoLegacyEndpoints(paths);
    });
  });

  test("mobile artifact drawer fills the viewport and closes to the composer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_STOP ${token} buat skill`);
      await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 60_000 });

      await page.getByRole("button", { name: "Lihat hasil" }).first().click();
      const title = page.getByRole("heading", { name: "File kerja" });
      await expect(title).toBeVisible();

      const viewport = page.viewportSize()!;
      const sheet = page.locator("[data-slot='sheet-content']");
      const box = await sheet.boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.width)).toBe(viewport.width);
      expect(Math.round(box!.height)).toBe(viewport.height);

      await page.getByRole("button", { name: "Close" }).click();
      await expect(title).toBeHidden();
      await expect(page.getByLabel("Instruksi untuk AI")).toBeVisible();
    });
  });
});
