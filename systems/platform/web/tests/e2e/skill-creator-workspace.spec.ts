import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

type RunPayload = Record<string, unknown> & {
  sessionId?: unknown;
  expectedWorkspaceVersion?: unknown;
};

type CreatorEvent = Record<string, unknown> & { type?: unknown; workspaceVersion?: unknown };

function observeCreatorNetwork(page: Page) {
  const paths: string[] = [];
  const urls: string[] = [];
  const requestLog: string[] = [];
  const sessionBodies: Array<Record<string, unknown>> = [];
  const sessionIds: string[] = [];
  const runBodies: RunPayload[] = [];
  const events: CreatorEvent[] = [];
  const stopRequests: string[] = [];
  const stopResponses: number[] = [];

  page.on("request", (request) => {
    const url = new URL(request.url());
    paths.push(url.pathname);
    urls.push(request.url());
    if (request.method() === "POST" && url.pathname === "/api/skill-creator/sessions") {
      requestLog.push("session");
      const body = request.postDataJSON() as Record<string, unknown> | null;
      if (body) sessionBodies.push(body);
    }
    if (request.method() === "POST" && url.pathname === "/api/skill-creator/run") {
      requestLog.push("run");
      const body = request.postDataJSON() as RunPayload | null;
      if (body) runBodies.push(body);
    }
    if (request.method() === "POST" && /\/api\/skill-creator\/sessions\/[^/]+\/stop$/.test(url.pathname)) {
      stopRequests.push(decodeURIComponent(url.pathname.split("/").at(-2)!));
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.request().method() === "POST" && url.pathname === "/api/skill-creator/sessions") {
      void response.json().then((body: { sessionId?: unknown }) => {
        if (typeof body.sessionId === "string") sessionIds.push(body.sessionId);
      }).catch(() => undefined);
    }
    if (response.request().method() === "POST" && /\/api\/skill-creator\/sessions\/[^/]+\/stop$/.test(url.pathname)) {
      stopResponses.push(response.status());
    }
    if (url.pathname !== "/api/skill-creator/run") return;
    void response.body().then((body) => {
      for (const line of body.toString("utf8").split("\n").filter(Boolean)) {
        try { events.push(JSON.parse(line) as CreatorEvent); } catch { /* request assertions report missing events */ }
      }
    }).catch(() => undefined);
  });

  return { paths, urls, requestLog, sessionBodies, sessionIds, runBodies, events, stopRequests, stopResponses };
}

async function expectSessionBacked(network: ReturnType<typeof observeCreatorNetwork>, options: { oneSession?: boolean } = {}) {
  await expect.poll(() => network.runBodies.length, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect.poll(() => network.sessionIds.length, { timeout: 20_000 }).toBeGreaterThan(0);
  expect(network.sessionBodies.length).toBeGreaterThan(0);
  expect(network.requestLog.indexOf("session")).toBeGreaterThanOrEqual(0);
  expect(network.requestLog.indexOf("session")).toBeLessThan(network.requestLog.indexOf("run"));
  for (const body of network.runBodies) {
    expect(typeof body.sessionId).toBe("string");
    expect(body.expectedWorkspaceVersion).toEqual(expect.any(Number));
    const retiredRunField = ["working", "Files"].join("");
    expect(Object.prototype.hasOwnProperty.call(body, retiredRunField)).toBe(false);
  }
  if (options.oneSession) {
    expect(new Set(network.runBodies.map((body) => body.sessionId))).toHaveSize(1);
    expect(network.sessionIds).toContain(network.runBodies[0]?.sessionId);
  }
}

async function expectAcceptedShellMarkers(network: ReturnType<typeof observeCreatorNetwork>) {
  await expect.poll(() => network.events.filter((event) => event.type === "operation_completed").length, { timeout: 20_000 }).toBeGreaterThan(0);
  const assistantText = network.events
    .filter((event) => event.type === "assistant_message")
    .map((event) => String(event.content ?? ""))
    .join("\n");
  expect(assistantText).toContain("BASH_CREATE");
  expect(assistantText).toContain("NODE_UPDATE");
  expect(assistantText).toContain("PYTHON_UPDATE");
  const completion = network.events.filter((event) => event.type === "operation_completed").at(-1);
  const snapshot = completion?.snapshot as { files?: Array<{ path?: string; text?: string | null }> } | undefined;
  const skill = snapshot?.files?.find((file) => file.path === "SKILL.md");
  expect(skill?.text).toContain("BASH_CREATE");
  expect(skill?.text).toContain("NODE_UPDATE");
  expect(skill?.text).toContain("PYTHON_UPDATE");
  expect(snapshot?.files?.some((file) => file.path === ".creator-delete-me")).toBe(false);
}

async function expectNoRetiredRequests(network: ReturnType<typeof observeCreatorNetwork>) {
  const oldSessionRoute = "/api/skill-creator/" + "session";
  const retired = network.paths.filter((path) =>
    path.includes("/transcript") || path.includes("/iteration") || path.includes("/skill-evaluations") ||
    path === oldSessionRoute || path.startsWith(`${oldSessionRoute}/`),
  );
  expect(retired).toEqual([]);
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
  await expect(page.getByText("Apakah Anda ingin saya melanjutkan penyusunan draft paket?")).toBeVisible({ timeout: 60_000 });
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

async function expectPromotionVersions(events: CreatorEvent[]) {
  await expect.poll(() => events.filter((event) => event.type === "working_files_changed").length, { timeout: 20_000 }).toBe(3);
  const promotions = events
    .filter((event) => event.type === "working_files_changed")
    .map((event) => event.workspaceVersion);
  expect(promotions).toEqual([2, 3, 4]);
  const completions = events
    .filter((event) => event.type === "operation_completed")
    .map((event) => event.workspaceVersion as number);
  expect(completions.length).toBeGreaterThan(0);
  for (let index = 1; index < completions.length; index += 1) {
    expect(completions[index]! - completions[index - 1]!).toBeGreaterThanOrEqual(0);
    expect(completions[index]! - completions[index - 1]!).toBeLessThanOrEqual(1);
  }
}

async function createInstitutionAndInvite(page: Page, fixture: PlatformFixture, input: { name: string; slug: string; email: string }) {
  await page.goto("/platform");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(input.name);
  await page.getByLabel("Slug").fill(input.slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: input.name }).click();
  await page.getByLabel("Email admin instansi").fill(input.email);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  const institution = await fixture.admin.from("institutions").select("id").eq("slug", input.slug).single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  const invitation = await fixture.admin.from("invitations").select("id").eq("institution_id", institution.data.id).eq("email", input.email).single();
  if (invitation.error) throw invitation.error;
  await fixture.bridgeInvitation(invitation.data.id, input.email);
}

async function configureWorkspaceAgent(page: Page, base: string, fixture: PlatformFixture) {
  await page.goto(`${base}/agent`);
  await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
  const agentId = page.url().split("/").at(-1)!;
  await page.getByLabel("Nama agent").fill(`Creator E2E ${fixture.tag}`);
  await page.getByLabel("Deskripsi").fill("Creator session shell E2E.");
  await page.getByLabel("Instruksi agent").fill("Jawab dari skill.");
  await page.getByLabel("Pesan fallback").fill("Tidak dapat menjawab.");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  return agentId;
}

test.describe("Skill Creator session-shell E2E", () => {
  test("platform create uses one session for collaborative multi-turn shell authoring, save, and publish", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = await sendCollaborative(page);
      await expectCreatorCardsInOrder(page);
      await expect(page.getByText("sop.md")).toBeVisible();
      await expect(page.getByText("printf", { exact: false })).toHaveCount(0);
      await expectPromotionVersions(network.events);
      await expectAcceptedShellMarkers(network);

      await page.getByRole("button", { name: "Lihat hasil" }).first().click();
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("heading", { name: "File kerja" })).toBeHidden();

      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
      await page.getByRole("button", { name: "Publikasikan" }).click();
      await expect(page.getByText("Dipublikasikan")).toBeVisible({ timeout: 20_000 });

      const { data: row } = await fixture.admin.from("skills").select("id").eq("name", `ppid-${token.slice(0, 8)}`).single();
      expect(row?.id).toBeTruthy();
      const published = await fixture.readPublishedRuntimeSkill(row!.id);
      expect(published.publication_status).toBe("published");
      expect(published.system_role).toBeNull();
      expect(published.archived_at).toBeNull();

      await expectSessionBacked(network, { oneSession: true });
      await expectNoRetiredRequests(network);
    });
  });

  test("workspace create and edit use the same session shell contract", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      const slug = `creator-${fixture.tag}`;
      await createInstitutionAndInvite(page, fixture, { name: `Creator ${fixture.tag}`, slug, email: fixture.emails.tenantA });
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      const base = `/workspace/${slug}`;
      const agentId = await configureWorkspaceAgent(page, base, fixture);
      await page.goto(`${base}/agent/${agentId}/skills/new`);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await sendCollaborative(page);
      await expectCreatorCardsInOrder(page);
      await page.getByRole("button", { name: "Editor manual" }).click();
      await expect(page.getByLabel("Edit SKILL.md")).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
      await expectSessionBacked(network, { oneSession: true });
      await expectNoRetiredRequests(network);
    });
  });

  test("autopilot crosses repeated shell/evaluation boundaries without Creator persistence", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_AUTOPILOT ${token} buat skill permohonan PPID`);
      await expect(page.getByLabel("Instruksi untuk AI")).toBeEnabled();
      await expect(page.getByText("Asumsi: paket akan memuat satu entrypoint SKILL.md.")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText("Hasil evaluasi kandidat vs baseline")).toHaveCount(4, { timeout: 180_000 });
      await expect(page.getByText("AI memperbarui paket Skill")).toHaveCount(4);
      await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 60_000 });
      const { data } = await fixture.admin.from("skills").select("id").eq("name", `auto-${token.slice(0, 8)}`).maybeSingle();
      expect(data).toBeNull();
      await expectSessionBacked(network);
      await expectNoRetiredRequests(network);
    });
  });

  test("queued correction, stop, and manual rollback preserve the stable checkpoint", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = randomUUID();
      await sendInstruction(page, `E2E_INTERRUPT ${token} buat skill`);
      await sendInstruction(page, "Gunakan format YYYY-MM-DD untuk tanggal");
      await expect(page.getByText("Draft siap ditinjau")).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText("Gunakan format YYYY-MM-DD untuk tanggal")).toBeVisible();

      await page.reload();
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await sendInstruction(page, `E2E_STOP ${randomUUID()} hentikan setelah checkpoint`);
      await expect(page.getByText("LONG_SHELL_STARTED")).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => network.events.some((event) => event.type === "activity_started" && event.capability === "exec_shell")).toBe(true);
      await page.getByRole("button", { name: "Hentikan AI" }).click();
      await expect(page.getByText("Dihentikan", { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => network.stopRequests.length, { timeout: 15_000 }).toBeGreaterThan(0);
      await expect.poll(() => network.stopResponses.length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(network.stopResponses.at(-1)).toBe(204);
      const stoppedSessionId = network.stopRequests.at(-1)!;
      expect(network.events.some((event) => event.type === "stopped" && event.sessionId === stoppedSessionId)).toBe(true);
      const gone = await page.request.get(`/api/skill-creator/sessions/${encodeURIComponent(stoppedSessionId)}?scope=${encodeURIComponent(JSON.stringify({ kind: "platform" }))}`, {
        headers: { origin: new URL(page.url()).origin },
      });
      expect(gone.status()).toBe(404);
      await expect(gone.json()).resolves.toMatchObject({ error: "CREATOR_SESSION_GONE" });
      await page.getByRole("button", { name: "Editor manual" }).click();
      const editor = page.getByLabel("Edit SKILL.md");
      await expect(editor).toHaveValue(/name: skill-baru/);
      await editor.fill(`---\nname: rollback-${token.slice(0, 8)}\ndescription: Manual rollback.\n---\nInstruksi manual.\n`);
      await page.getByRole("button", { name: "Validasi" }).click();
      await expect(page.getByText("Tidak ada error validasi.")).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Simpan", exact: true }).click();
      await expect(page.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
      await expectSessionBacked(network);
      await expectNoRetiredRequests(network);
    });
  });

  test("failed exec_shell leaves the accepted checkpoint and version unchanged", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      await sendInstruction(page, `E2E_FAILED_SHELL ${randomUUID()} uji command gagal`);
      await expect(page.getByText("SHELL_FAILURE_EXPECTED")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText("Draft tetap pada checkpoint terakhir.")).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => network.events.filter((event) => event.type === "operation_completed").length, { timeout: 20_000 }).toBeGreaterThan(1);
      const completions = network.events.filter((event) => event.type === "operation_completed");
      const accepted = completions.find((event) => event.workspaceVersion === 2)!;
      const failed = completions.at(-1)!;
      expect(accepted.workspaceVersion).toBe(2);
      expect(failed.workspaceVersion).toBe(2);
      const projectSnapshot = (event: CreatorEvent) => {
        const snapshot = event.snapshot as { workspaceVersion?: number; rootChecksum?: string; files?: Array<{ path?: string; text?: string | null; checksum?: string; byteSize?: number }> };
        return {
          workspaceVersion: snapshot.workspaceVersion,
          rootChecksum: snapshot.rootChecksum,
          files: snapshot.files?.map((file) => ({ path: file.path, text: file.text, checksum: file.checksum, byteSize: file.byteSize })),
        };
      };
      expect(projectSnapshot(failed)).toEqual(projectSnapshot(accepted));
      const failedSnapshot = failed.snapshot as { files?: Array<{ path?: string; text?: string | null }> };
      expect(failedSnapshot.files?.some((file) => file.text?.includes("SHELL_FAILURE_MUTATION"))).toBe(false);
      expect(failedSnapshot.files?.some((file) => file.path === "failed-mutated.txt")).toBe(false);
      await expectSessionBacked(network, { oneSession: true });
    });
  });

  test("workflow sessions pin their revision while a forced cutover reaches new sessions", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      const browser = page.context().browser()!;
      const original = await fixture.admin.from("skills")
        .select("package_revision_id,publication_status,archived_at")
        .eq("system_role", "skill_creator_workflow")
        .single();
      expect(original.error).toBeNull();
      const originalState = original.data!;
      try {
        const workflow = await fixture.admin.from("skills").select("id").eq("system_role", "skill_creator_workflow").single();
        expect(workflow.data?.id).toBeTruthy();
        const workflowSkillId = workflow.data!.id;

        const contextB = await browser.newContext();
        const pageB = await contextB.newPage();
        try {
          await login(pageB, fixture.emails.platform);
          await pageB.goto(`/platform/skills/${workflowSkillId}`);
          await pageB.getByRole("button", { name: "Editor manual" }).click();
          const editorB = pageB.getByLabel("Edit SKILL.md");
          await editorB.fill(`${await editorB.inputValue()}\nE2E_WORKFLOW_MARKER_OLD_${fixture.tag}\n`);
          await pageB.getByRole("button", { name: "Simpan", exact: true }).click();
          await expect(pageB.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
        } finally { await contextB.close(); }

        await login(page, fixture.emails.platform);
        await openPlatformCreate(page);
        await sendInstruction(page, `E2E_WORKFLOW_PIN ${randomUUID()} mulai`);
        await expect(page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_OLD_${fixture.tag}`)).toBeVisible({ timeout: 60_000 });

        const contextC = await browser.newContext();
        const pageC = await contextC.newPage();
        try {
          await login(pageC, fixture.emails.platform);
          await pageC.goto(`/platform/skills/${workflowSkillId}`);
          await pageC.getByRole("button", { name: "Editor manual" }).click();
          const editorC = pageC.getByLabel("Edit SKILL.md");
          await editorC.fill(`${await editorC.inputValue()}\nE2E_WORKFLOW_MARKER_NEW_${fixture.tag}\n`);
          await pageC.getByRole("button", { name: "Simpan", exact: true }).click();
          await expect(pageC.getByText("Tersimpan", { exact: true })).toBeVisible({ timeout: 20_000 });
        } finally { await contextC.close(); }

        await sendInstruction(page, "Lanjutkan");
        await expect(page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_OLD_${fixture.tag}`)).toHaveCount(2);
        await page.reload();
        await openPlatformCreate(page);
        await sendInstruction(page, `E2E_WORKFLOW_PIN ${randomUUID()} mulai lagi`);
        await expect(page.getByText(`Workflow marker: E2E_WORKFLOW_MARKER_NEW_${fixture.tag}`)).toBeVisible({ timeout: 60_000 });
        await expectNoRetiredRequests(network);
      } finally {
        await fixture.admin.from("skills").update({
          package_revision_id: originalState.package_revision_id,
          publication_status: originalState.publication_status,
          archived_at: originalState.archived_at,
        }).eq("system_role", "skill_creator_workflow");
      }
    });
  });

  test("reload discards unsaved session state and keeps the server draft", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const network = observeCreatorNetwork(page);
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      const token = await sendCollaborative(page);
      await expectCreatorCardsInOrder(page);
      await page.reload();
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await expect(page.getByText("AI memperbarui paket Skill")).toHaveCount(0);
      await expect(page.getByText("Hasil evaluasi kandidat vs baseline")).toHaveCount(0);
      await page.getByRole("button", { name: "Editor manual" }).click();
      await expect(page.getByLabel("Edit SKILL.md")).toHaveValue(/name: skill-baru/);
      const { data } = await fixture.admin.from("skills").select("id").eq("name", `ppid-${token.slice(0, 8)}`).maybeSingle();
      expect(data).toBeNull();
      await expectNoRetiredRequests(network);
    });
  });

  test("mobile artifact drawer returns focus to the composer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await openPlatformCreate(page);
      await sendInstruction(page, `E2E_STOP ${randomUUID()} buat skill`);
      await expect(page.getByText("AI memperbarui paket Skill")).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Lihat hasil" }).first().click();
      const title = page.getByRole("heading", { name: "File kerja" });
      await expect(title).toBeVisible();
      const viewport = page.viewportSize()!;
      const box = await page.locator("[data-slot='sheet-content']").boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.width)).toBe(viewport.width);
      expect(Math.round(box!.height)).toBe(viewport.height);
      await page.getByRole("button", { name: "Close" }).click();
      await expect(title).toBeHidden();
      await expect(page.getByLabel("Instruksi untuk AI")).toBeVisible();
    });
  });
});
