import { expect, test, type Page } from "@playwright/test";
import { platformE2EEnabled, withPlatformFixture } from "./helpers/platform-fixture";

const SKILL_NAME = "progressive-disclosure-demo";
const CONVERSATION_ID = "10000000-0000-4000-8000-000000000001";

type MockOptions = { skillName: string };

async function installProgressiveDisclosureProtocol(page: Page, options: MockOptions) {
  let version = 0;
  const messages: Array<Record<string, unknown>> = [];
  await page.route("**/api/gov-agent/conversations/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const conversation = () => ({
      conversationId: CONVERSATION_ID,
      version,
      state: "active",
      messages,
      prompt: null,
    });
    if (pathname.endsWith("/current") && request.method() === "POST") {
      await route.fulfill({ json: conversation() });
      return;
    }
    if (
      pathname === `/api/gov-agent/conversations/${CONVERSATION_ID}` &&
      request.method() === "GET"
    ) {
      await route.fulfill({ json: conversation() });
      return;
    }
    if (!pathname.endsWith("/turns") || request.method() !== "POST") {
      await route.fallback();
      return;
    }
    const payload = request.postDataJSON() as { input?: { type?: string; text?: string } };
    const text = payload.input?.type === "message" ? (payload.input.text ?? "") : "";
    const explicitActivation = text.trim().startsWith(`$${options.skillName}`);
    const requestsReference = /referensi|alur/i.test(text);
    const assistantText =
      explicitActivation && requestsReference
        ? "Jawaban menggunakan instruksi Skill dan hanya referensi references/alur.md yang diminta."
        : explicitActivation
          ? "Jawaban menggunakan instruksi Skill."
          : "Jawaban informasi publik umum tanpa aktivasi Skill.";
    const messageId =
      version === 0
        ? "10000000-0000-4000-8000-000000000003"
        : "10000000-0000-4000-8000-000000000005";
    const userId =
      version === 0
        ? "10000000-0000-4000-8000-000000000002"
        : "10000000-0000-4000-8000-000000000004";
    const events: Array<Record<string, unknown>> = [
      { version: 1, type: "session", conversationId: CONVERSATION_ID, snapshotVersion: version },
    ];
    if (explicitActivation) {
      events.push(
        { version: 1, type: "tool_status", tool: "activate_skill", status: "started" },
        { version: 1, type: "tool_status", tool: "activate_skill", status: "succeeded" },
      );
      if (requestsReference) {
        events.push(
          { version: 1, type: "tool_status", tool: "read_skill_resource", status: "started" },
          { version: 1, type: "tool_status", tool: "read_skill_resource", status: "succeeded" },
        );
      }
    }
    events.push(
      { version: 1, type: "token", delta: assistantText },
      {
        version: 1,
        type: "done",
        messageId,
        finalState: "completed",
        snapshotVersion: version + 1,
      },
    );
    messages.push(
      {
        id: userId,
        role: "user",
        content: text,
        status: "committed",
        citations: [],
        attachments: [],
      },
      {
        id: messageId,
        role: "assistant",
        content: assistantText,
        status: "committed",
        citations: [],
        attachments: [],
      },
    );
    version += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/x-ndjson",
      body: `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    });
  });
}

test.describe("Gov-Agent progressive Skill disclosure", () => {
  test("activates a Skill and reads a resource only for an explicit matching request", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await installProgressiveDisclosureProtocol(page, { skillName: SKILL_NAME });
    await page.goto("/");

    const heroInput = page.getByRole("textbox", { name: "Tanyakan layanan publik" });
    await expect(heroInput).toBeVisible();
    const firstTurnResponsePromise = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().includes("/turns"),
    );
    await heroInput.fill(`$${SKILL_NAME} jelaskan alur dan referensi`);
    await heroInput.press("Enter");

    const dialog = page.getByRole("dialog", { name: /gov-agent/i });
    await expect(dialog).toBeVisible();
    const firstTurnResponse = await firstTurnResponsePromise;
    const firstTurnEvents = (await firstTurnResponse.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; tool?: string; status?: string });
    expect(firstTurnEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_status",
          tool: "activate_skill",
          status: "succeeded",
        }),
        expect.objectContaining({
          type: "tool_status",
          tool: "read_skill_resource",
          status: "succeeded",
        }),
      ]),
    );
    await expect(
      dialog.getByText(/menggunakan instruksi Skill dan hanya referensi references\/alur\.md/i),
    ).toBeVisible({ timeout: 15_000 });

    const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
    const secondTurnResponsePromise = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().includes("/turns"),
    );
    await composer.fill("Apa informasi publik umum?");
    await composer.press("Enter");
    const secondTurnEvents = (await (await secondTurnResponsePromise).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; tool?: string });
    expect(secondTurnEvents.some((event) => event.type === "tool_status")).toBe(false);
    await expect(dialog.getByText(/informasi publik umum tanpa aktivasi Skill/i)).toBeVisible({
      timeout: 15_000,
    });
  });

  test("hosted runtime activates a published Skill from the explicit leading token", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    test.skip(
      !platformE2EEnabled() || process.env.RUN_GOV_AGENT_SKILL_LIVE_E2E !== "true",
      "Requires the confirmed platform E2E target and RUN_GOV_AGENT_SKILL_LIVE_E2E=true",
    );
    await withPlatformFixture(async (fixture) => {
      const name = `progressive-live-${fixture.tag}`;
      const marker = `LIVE_SKILL_MARKER_${fixture.tag}`;
      await fixture.createProgressiveDisclosureSkill({
        name,
        description: "Gunakan Skill ini untuk permintaan prosedur fixture.",
        instructions: `Jawaban harus menyebut marker ${marker}.`,
        resources: [{ path: "references/alur.md", text: `Referensi resmi ${marker}.` }],
      });

      await page.goto("/");
      const heroInput = page.getByRole("textbox", { name: "Tanyakan layanan publik" });
      await expect(heroInput).toBeVisible();
      const turnResponsePromise = page.waitForResponse(
        (response) => response.request().method() === "POST" && response.url().includes("/turns"),
      );
      await heroInput.fill(`$${name} jelaskan prosedur fixture`);
      await heroInput.press("Enter");
      const turnResponse = await turnResponsePromise;
      expect(turnResponse.status()).toBe(200);
      const events = (await turnResponse.text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; tool?: string; status?: string });
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "tool_status",
            tool: "activate_skill",
            status: "succeeded",
          }),
        ]),
      );
      const dialog = page.getByRole("dialog", { name: /gov-agent/i });
      await expect(dialog.getByTestId("message-error")).toHaveCount(0);
      await expect(dialog.getByTestId("message-text")).toContainText(marker, { timeout: 30_000 });
    });
  });
});
