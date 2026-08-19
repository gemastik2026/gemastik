import { expect, test, type Page } from "@playwright/test";
import {
  createPpidInstitutionAdmin,
  login,
  platformE2EEnabled,
  withPlatformFixture,
} from "./helpers/platform-fixture";

const liveRequested = process.env.RUN_PLATFORM_LIVE_E2E === "true";
test.skip(!liveRequested, "Set RUN_PLATFORM_LIVE_E2E=true to run the live AI-plane PPID gate.");

type RunBody = Record<string, unknown> & { scope?: Record<string, unknown> };
type CreatorEvent = Record<string, unknown> & { type?: string };

function observeLiveCreator(page: Page) {
  const runBodies: RunBody[] = [];
  const events: CreatorEvent[] = [];
  const responseBodies: string[] = [];
  const responsePromises: Promise<void>[] = [];

  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "POST" || url.pathname !== "/api/skill-creator/run") return;
    const body = request.postDataJSON() as RunBody | null;
    if (body) runBodies.push(body);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.request().method() !== "POST" || url.pathname !== "/api/skill-creator/run") return;
    const pending = response.body().then((body) => {
      const text = body.toString("utf8");
      responseBodies.push(text);
      for (const line of text.split("\n").filter(Boolean)) {
        try {
          const event = JSON.parse(line) as CreatorEvent;
          events.push(event);
          const detail = event.type === "operation_completed"
            ? ` continue=${String(event.continue)} workspaceVersion=${String(event.workspaceVersion)}`
            : event.type === "error" ? ` ${JSON.stringify(event)}` : "";
          console.log(`[live-creator-event] ${String(event.type ?? "unknown")}${detail}`);
        } catch { /* assertion below reports missing events */ }
      }
    }).catch(() => undefined);
    responsePromises.push(pending);
  });

  return { runBodies, events, responseBodies, responsePromises };
}

async function sendInstruction(page: Page, instruction: string) {
  const composer = page.getByLabel("Instruksi untuk AI");
  await expect(composer).toBeEnabled({ timeout: 30_000 });
  await composer.fill(instruction);
  const submit = page.getByRole("button", { name: "Kirim instruksi" });
  await expect(submit).toBeEnabled({ timeout: 10_000 });
  await submit.click();
}

test.describe("Skill Creator live AI-plane PPID acceptance", () => {
  test("institution-admin PPID journey reaches a friendly ready result after the quality loop", async ({ page }) => {
    if (!platformE2EEnabled()) {
      throw new Error("RUN_PLATFORM_LIVE_E2E=true requires the confirmed platform E2E target and cleanup credentials.");
    }

    await withPlatformFixture(async (fixture) => {
      const network = observeLiveCreator(page);
      await login(page, fixture.emails.platform);
      const ppid = await createPpidInstitutionAdmin(page, fixture, {
        name: `PPID Live Creator ${fixture.tag}`,
        slug: `ppid-live-${fixture.tag}`,
        email: fixture.emails.tenantA,
      });
      await page.context().clearCookies();
      await login(page, ppid.email);
      await page.goto(`/workspace/${ppid.slug}/skills/creator/new`);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      // The composer/controller can finish mounting one React turn after the
      // handshake. `sendInstruction` waits for the live enabled control and
      // the client-side pending queue preserves the instruction across that
      // boundary, so this acceptance does not depend on a transient header
      // label during Fast Refresh.

      await sendInstruction(page, [
        "Buat satu Skill untuk admin PPID bernama layanan-informasi-publik.",
        "Gunakan Bahasa Indonesia yang mudah dipahami. Skill harus membantu menjawab permohonan informasi publik",
        "dengan langkah pemeriksaan status, pengecualian informasi, dan eskalasi yang aman.",
        "Untuk acceptance ini, respons terhadap pertanyaan 'Status permohonan saya?' wajib dimulai dengan token persis STATUS_PPID_OK.",
        "Tetapkan tepat satu kasus uji tanpa rubric: prompt 'Status permohonan saya?' dengan criterion contains STATUS_PPID_OK, serta tool_not_called untuk search_knowledge dan call_read_only_mcp.",
        "Jangan cari Knowledge atau MCP.",
        "Setelah menulis atau memperbaiki file, panggil run_validation lalu run_behavioral_evaluation; perbaiki kegagalan dan ulangi sampai lulus, baru panggil report_ready.",
      ].join(" "));

      await expect.poll(
        () => network.runBodies.some((body) => body.runReason === "admin_instruction" || body.runReason === "automatic_continuation"),
        { timeout: 60_000 },
      ).toBe(true);
      await expect.poll(
        () => network.events.some((event) => event.type === "ready")
          || network.events.some((event) => event.type === "test_cases_defined"),
        { timeout: 720_000 },
      ).toBe(true);
      await expect.poll(() => network.events.some((event) => event.type === "ready"), { timeout: 720_000 }).toBe(true);
      await expect(page.getByText("Skill siap ditinjau", { exact: true })).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => network.events.some((event) => event.type === "operation_completed"), { timeout: 30_000 }).toBe(true);
      await Promise.all(network.responsePromises);

      const eventTypes = new Set(network.events.map((event) => event.type));
      for (const type of ["test_cases_defined", "validation_result", "evaluation_result", "ready", "operation_completed"]) {
        expect(eventTypes.has(type)).toBe(true);
      }
      const validValidations = network.events.filter((event) => event.type === "validation_result" && event.status === "valid");
      expect(validValidations.length).toBeGreaterThan(0);
      const ready = network.events.find((event) => event.type === "ready");
      expect(ready?.quality).toEqual(expect.objectContaining({ validation: "valid" }));
      expect(network.events.filter((event) => event.type === "operation_completed").at(-1)?.continue).toBe(false);

      expect(network.runBodies.length).toBeGreaterThan(0);
      for (const body of network.runBodies) {
        expect(body.mode).toBe("autopilot");
        expect(body.scope).toEqual(expect.objectContaining({ kind: "workspace", institutionSlug: ppid.slug }));
      }
      expect(network.runBodies.some((body) => body.runReason === "automatic_continuation")).toBe(true);

      const serialized = `${await page.locator("body").innerText()}\n${network.responseBodies.join("\n")}`;
      expect(serialized).not.toContain('{"kind":"ready"');
      expect(serialized).not.toMatch(/"kind"\s*:\s*"ready"\s*,\s*"status"\s*:\s*"ready"/);
      const assistantMessages = network.events
        .filter((event) => event.type === "assistant_message")
        .map((event) => String(event.content ?? ""));
      expect(assistantMessages.some((message) => message.includes('"kind":"ready"'))).toBe(false);
    });
  });
});
