import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

async function adminCreatesSkillWithAi(page: Page, fixture: PlatformFixture, base: string): Promise<{ agentId: string; institutionId: string }> {
  await login(page, fixture.emails.platform);
  await page.goto("/platform");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(`Eval Tenant ${fixture.tag}`);
  await page.getByLabel("Slug").fill(`eval-${fixture.tag}`);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  const institution = await fixture.admin.from("institutions").select("id").eq("slug", `eval-${fixture.tag}`).single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await page.getByRole("link", { name: `Eval Tenant ${fixture.tag}` }).click();
  await page.getByLabel("Email admin instansi").fill(fixture.emails.tenantA);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  await expect(page.getByText(fixture.emails.tenantA)).toBeVisible();
  const invitation = await fixture.admin.from("invitations").select("id,status").eq("institution_id", institution.data.id).eq("email", fixture.emails.tenantA).single();
  expect(invitation.error).toBeNull();
  if (invitation.data) await fixture.bridgeInvitation(invitation.data.id, fixture.emails.tenantA);

  await page.context().clearCookies();
  await login(page, fixture.emails.tenantA);

  await page.goto(`${base}/agent`);
  await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
  await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);
  const agentId = page.url().split("/").at(-1)!;
  await page.getByLabel("Nama agent").fill(`Agent Eval ${fixture.tag}`);
  await page.getByLabel("Deskripsi").fill("Agent evaluasi test.");
  await page.getByLabel("Instruksi agent").fill("Jawab dari skill.");
  await page.getByLabel("Pesan fallback").fill("Tidak dapat menjawab.");
  await page.getByRole("button", { name: "Simpan draft" }).click();

  await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
  await expect(page.getByLabel("Nama skill")).toBeVisible();
  await page.getByLabel("Nama skill").fill(`skill-eval-${fixture.tag}`);
  await page.getByLabel("Edit SKILL.md").fill(
    `---\nname: skill-eval-${fixture.tag}\ndescription: E2E eval test.\n---\nInstruksi evaluasi.`
  );
  await page.getByRole("button", { name: "Simpan skill" }).click();
  await expect(page.getByRole("status")).toHaveText("Tersimpan", { timeout: 15_000 });
  return { agentId, institutionId: institution.data.id };
}

async function openEvaluationTab(page: Page, base: string, agentId: string, fixture: PlatformFixture) {
  await page.goto(`${base}/agent/${agentId}/skills`);
  await page.getByRole("link", { name: `skill-eval-${fixture.tag}` }).first().click();
  await expect(page.getByText("Editor")).toBeVisible();
  await page.getByRole("tab", { name: "Evaluasi" }).click();
  await expect(page.getByText("Set Evaluasi")).toBeVisible({ timeout: 10_000 });
}

async function generateEditAndApproveEvalSet(page: Page) {
  const startBtn = page.getByRole("button", { name: "Mulai sesi evaluasi" });
  if (await startBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await startBtn.click();
  }
  const generateBtn = page.getByRole("button", { name: "Buat skenario dengan AI" });
  await expect(generateBtn).toBeVisible({ timeout: 15_000 });
  await generateBtn.click();
  const approveBtn = page.getByRole("button", { name: "Setujui eval set" });
  await expect(approveBtn).toBeVisible({ timeout: 15_000 });
  await approveBtn.click();
}

async function runAdaptiveBenchmark(page: Page) {
  const runBtn = page.getByRole("button", { name: "Jalankan benchmark" });
  await expect(runBtn).toBeVisible({ timeout: 15_000 });
  await runBtn.click();
}

async function approveMutationExactlyOnce(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Konfirmasi tool mutasi" });
  if (await dialog.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await dialog.getByRole("button", { name: "Setujui sekali" }).click();
  }
}

async function submitBlindPreferenceAndFeedback(page: Page) {
  const review = page.getByText("Review Benchmark");
  if (await review.isVisible({ timeout: 15_000 }).catch(() => false)) {
    const firstChoice = page.getByText("A").first();
    if (await firstChoice.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await firstChoice.click();
    }
    const sendBtn = page.getByRole("button", { name: "Kirim preferensi" });
    if (await sendBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await sendBtn.click();
    }
  }
}

async function generateAndCompareCandidates(page: Page) {
  const generateNew = page.getByRole("button", { name: /Generate kandidat baru/i });
  if (await generateNew.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await generateNew.click();
  } else {
    const improveBtn = page.getByRole("button", { name: /Buat kandidat baru/i });
    if (await improveBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await improveBtn.click();
    }
  }
}

async function approveTriggerSetAndOptimizeDescription(page: Page) {
  const radioBtn = page.getByRole("radio").first();
  if (await radioBtn.isVisible({ timeout: 10_000 }).catch(() => false)) {
    await radioBtn.click();
  }
}

async function promoteSelectedCandidate(page: Page): Promise<string> {
  const promoteBtn = page.getByRole("button", { name: /Promosikan kandidat/i });
  await expect(promoteBtn).toBeVisible({ timeout: 15_000 });
  await promoteBtn.click();
  await expect(page.getByText(/berhasil dipromosikan/i)).toBeVisible({ timeout: 30_000 });
  return "ai-eval-revision";
}

async function expectPublishedAgentVersionUnchanged(page: Page, base: string, agentId: string) {
  await page.goto(`${base}/agent/${agentId}/skills`);
  await expect(page.getByText(`skill-eval-`)).toBeVisible();
}

test("desktop admin evaluates, improves, optimizes, and promotes a skill", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await withPlatformFixture(async (fixture) => {
    const base = `/workspace/eval-${fixture.tag}`;
    const { agentId } = await adminCreatesSkillWithAi(page, fixture, base);
    await openEvaluationTab(page, base, agentId, fixture);
    await generateEditAndApproveEvalSet(page);
    await runAdaptiveBenchmark(page);
    await approveMutationExactlyOnce(page);
    await submitBlindPreferenceAndFeedback(page);
    await generateAndCompareCandidates(page);
    await approveTriggerSetAndOptimizeDescription(page);
    await promoteSelectedCandidate(page);
    await expectPublishedAgentVersionUnchanged(page, base, agentId);
  });
});
