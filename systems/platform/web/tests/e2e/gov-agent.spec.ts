import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectInitialOverlayFits(page: Page) {
  const body = page.locator(".gov-agent-dialog__body");
  const topicCards = page.locator(".topic-card");

  await expect(page.getByRole("heading", { name: "Halo!" })).toBeVisible();
  await expect(topicCards).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    await expect(topicCards.nth(index)).toBeVisible();
    await expect(topicCards.nth(index)).toBeInViewport();
  }
  await expect(page.locator(".gov-agent-composer")).toBeVisible();
  await expect(page.locator(".gov-agent-dialog__footer")).toHaveCount(0);
  await expect(
    page.getByText(/percakapan aman dan data anda dilindungi/i),
  ).toHaveCount(0);

  const centering = await body.evaluate((element) => {
    const welcome = element.querySelector<HTMLElement>(".gov-agent-welcome");
    const topics = element.querySelector<HTMLElement>(".gov-agent-topics");
    const composer = element.querySelector<HTMLElement>(".gov-agent-composer");
    if (!welcome || !topics || !composer) {
      throw new Error("Overlay regions missing");
    }

    const style = getComputedStyle(element);
    const bodyBox = element.getBoundingClientRect();
    const welcomeBox = welcome.getBoundingClientRect();
    const topicsBox = topics.getBoundingClientRect();
    const composerBox = composer.getBoundingClientRect();
    return {
      above: welcomeBox.top - bodyBox.top - Number.parseFloat(style.paddingTop),
      below: composerBox.top - topicsBox.bottom,
    };
  });
  expect(Math.abs(centering.above - centering.below)).toBeLessThanOrEqual(2);

  const counter = await page.locator(".gov-agent-composer__count").evaluate(
    (node) => {
      const field = node.closest<HTMLElement>(".gov-agent-composer__field");
      if (!field) throw new Error("Composer field missing");

      const countBox = node.getBoundingClientRect();
      const fieldBox = field.getBoundingClientRect();
      return {
        isBelow: countBox.top >= fieldBox.bottom,
        rightDelta: Math.abs(countBox.right - fieldBox.right),
      };
    },
  );
  expect(counter.isBelow).toBe(true);
  expect(counter.rightDelta).toBeLessThanOrEqual(1);

  const bodyOverflow = await body.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(bodyOverflow.scrollHeight).toBeLessThanOrEqual(
    bodyOverflow.clientHeight + 1,
  );
}

test("desktop Gov-Agent journey and floating trigger", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");
  await expect(page).toHaveTitle(/Pemkab Bojonegoro/);
  await expect(page.getByRole("heading", { name: "PEMKAB BOJONEGORO" })).toBeVisible();
  const hero = page.getByTestId("official-hero");
  const chatEntry = page.getByRole("button", {
    name: /ceritakan kebutuhan anda kepada gov-agent/i,
  });
  await expect(hero).toContainText("PEMKAB BOJONEGORO");
  await expect(chatEntry).toBeVisible();
  expect(
    await chatEntry.evaluate(
      (element) => element.closest("[data-testid='official-hero']") !== null,
    ),
  ).toBe(true);
  const chatEntryBox = await chatEntry.boundingBox();
  expect(chatEntryBox).not.toBeNull();
  expect(chatEntryBox?.width).toBeLessThanOrEqual(640);
  await expect(page.locator("[data-nextjs-dialog-overlay]")).toHaveCount(0);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-desktop.png" });

  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  const desktopMascotViewport = dialog.locator(
    ".gov-agent-welcome__mascot-viewport",
  );
  await expect(desktopMascotViewport).toBeVisible();
  await expect(desktopMascotViewport).toHaveCSS("overflow", "hidden");
  await expect(desktopMascotViewport).toHaveCSS("width", "208px");
  await expect(desktopMascotViewport).toHaveCSS("height", "152px");
  await page.waitForTimeout(350);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width).toBeGreaterThanOrEqual(1440 * 0.83);
  expect(box?.width).toBeLessThanOrEqual(1440 * 0.93);
  expect(box?.height).toBeGreaterThanOrEqual(1000 * 0.81);
  expect(box?.height).toBeLessThanOrEqual(1000 * 0.91);
  await expectInitialOverlayFits(page);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-dialog.png" });

  await page.getByRole("button", { name: /persyaratan ktp/i }).click();
  await expect(page.getByText(/layanan Dukcapil/i)).toBeVisible();
  const input = page.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await input.fill("Bagaimana cara membayar PBB?");
  await page.getByRole("button", { name: /kirim pesan/i }).click();
  await expect(page.getByText(/pajak daerah atau PBB/i)).toBeVisible();

  const dialogBody = page.locator(".gov-agent-dialog__body");
  const conversationMessages = page.locator(".conversation__messages");
  const bodyOverflow = await dialogBody.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  const messageOverflow = await conversationMessages.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));

  expect(bodyOverflow.scrollHeight).toBeLessThanOrEqual(
    bodyOverflow.clientHeight + 1,
  );
  expect(messageOverflow.scrollHeight).toBeGreaterThan(
    messageOverflow.clientHeight,
  );
  await expect(page.locator(".gov-agent-composer")).toBeVisible();
  await expect(page.locator(".gov-agent-dialog__footer")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.locator(".service-promise").scrollIntoViewIfNeeded();
  const floating = page.getByRole("button", { name: /buka bantuan gov-agent/i });
  await expect(floating).toBeVisible();
  await page.waitForTimeout(350);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-floating.png" });
  await floating.click();
  await expect(dialog).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test("short laptop shows the complete initial overlay without scrolling", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();

  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(350);
  const box = await dialog.boundingBox();

  expect(box).not.toBeNull();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1366);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(768);
  await expectInitialOverlayFits(page);
});

test("mobile layout stays inside the viewport", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chromium");
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "PEMKAB BOJONEGORO" })).toBeVisible();
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();

  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  const mobileMascotViewport = dialog.locator(
    ".gov-agent-welcome__mascot-viewport",
  );
  await expect(mobileMascotViewport).toBeHidden();
  await expect(mobileMascotViewport).toHaveCSS("overflow", "hidden");
  await expect(mobileMascotViewport).toHaveCSS("display", "none");
  await expect(mobileMascotViewport).toHaveCSS("width", "110px");
  await expect(mobileMascotViewport).toHaveCSS("height", "82px");
  await page.waitForTimeout(350);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);
  await expectInitialOverlayFits(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-mobile.png" });
  expect(consoleErrors).toEqual([]);
});

test("desktop Gov-Agent conversation resume across page reload", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");
  await expect(page).toHaveTitle(/Pemkab Bojonegoro/);

  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Apa syarat KTP?");
  await composer.press("Enter");
  await expect(dialog.getByText(/sumber resmi/i)).toBeVisible({ timeout: 30_000 });

  const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
  expect(conversationId).toBeTruthy();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.reload();
  await page.waitForLoadState("networkidle");

  const floatingButton = page.getByRole("button", { name: /buka bantuan gov-agent/i });
  await expect(floatingButton).toBeVisible();
  await floatingButton.click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("conversation-id")).toHaveAttribute("data-value", conversationId!, { timeout: 15_000 });

  await composer.fill("Pertanyaan lanjutan");
  await composer.press("Enter");
  await expect(page.getByText("Pertanyaan lanjutan")).toBeVisible({ timeout: 10_000 });

  expect(consoleErrors).toEqual([]);
});

test("desktop Gov-Agent dialog has no critical or serious axe violations", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  await page.goto("/");
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(500);

  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
});

test("desktop Gov-Agent new conversation clears messages", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  await page.goto("/");
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  await page.getByRole("button", { name: /persyaratan ktp/i }).click();
  await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({ timeout: 15_000 });

  const newConversationButton = dialog.getByRole("button", {
    name: /buat chat baru/i,
  });
  const closeButton = dialog.getByRole("button", { name: /tutup gov-agent/i });
  const [newConversationBox, closeBox] = await Promise.all([
    newConversationButton.boundingBox(),
    closeButton.boundingBox(),
  ]);

  expect(newConversationBox).not.toBeNull();
  expect(closeBox).not.toBeNull();
  expect(
    (newConversationBox?.x ?? 0) + (newConversationBox?.width ?? 0),
  ).toBeLessThanOrEqual(closeBox?.x ?? 0);

  await newConversationButton.click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: /hapus dan mulai baru/i }).click();

  await expect(dialog.getByText(/layanan Dukcapil/i)).toHaveCount(0);
  await expect(dialog.getByRole("heading", { name: "Halo!" })).toBeVisible();
});

test("desktop Gov-Agent keyboard navigation", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /persyaratan ktp/i })).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({ timeout: 15_000 });

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.focus();
  await page.keyboard.type("Bagaimana cara bayar PBB?");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(/pajak daerah|PBB/i)).toBeVisible({ timeout: 15_000 });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("desktop Gov-Agent Pajak Daerah quick topic completes once without a generic error", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  const consoleErrors: string[] = [];
  const turnRequests: Array<Record<string, unknown>> = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      consoleErrors.push(message.text());
    }
  });
  page.on("request", (request) => {
    if (
      request.method() === "POST"
      && /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(new URL(request.url()).pathname)
    ) {
      turnRequests.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: /lampirkan berkas/i }).first().click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("conversation-id")).toHaveCount(1, { timeout: 15_000 });

  const turnResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST"
    && /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(new URL(response.url()).pathname),
  );
  await dialog.getByRole("button", { name: /pajak daerah/i }).click();
  const turnResponse = await turnResponsePromise;
  expect(turnResponse.status()).toBe(200);
  await turnResponse.finished();
  await expect(dialog.getByText("Bagaimana cara mengecek atau membayar pajak daerah?"))
    .toBeVisible();
  await expect(dialog.getByTestId("message-text")).toHaveCount(1, { timeout: 30_000 });
  await expect(dialog.getByTestId("message-error")).toHaveCount(0);

  expect(turnRequests).toHaveLength(1);
  expect(turnRequests[0]).toMatchObject({
    input: {
      type: "message",
      text: "Bagaimana cara mengecek atau membayar pajak daerah?",
      attachmentIds: [],
    },
  });
  expect(consoleErrors).toEqual([]);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-pajak-daerah.png" });
});

test("desktop Gov-Agent Cek Bansos quick topic completes once without a generic error", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  const consoleErrors: string[] = [];
  const turnRequests: Array<Record<string, unknown>> = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      consoleErrors.push(message.text());
    }
  });
  page.on("request", (request) => {
    if (
      request.method() === "POST"
      && /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(new URL(request.url()).pathname)
    ) {
      turnRequests.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: /lampirkan berkas/i }).first().click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  await expect(dialog.getByTestId("conversation-id")).toHaveCount(1, { timeout: 15_000 });
  const turnResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST"
    && /\/api\/gov-agent\/conversations\/[^/]+\/turns$/.test(new URL(response.url()).pathname),
  );
  await dialog.getByRole("button", { name: /cek bansos/i }).click();
  const turnResponse = await turnResponsePromise;
  expect(turnResponse.status()).toBe(200);
  await turnResponse.finished();
  await expect(dialog.getByText("Bagaimana cara memeriksa status bantuan sosial?"))
    .toBeVisible();
  await expect(dialog.getByTestId("message-text")).toHaveCount(1, { timeout: 30_000 });
  await expect(dialog.getByTestId("message-error")).toHaveCount(0);

  expect(turnRequests).toHaveLength(1);
  expect(turnRequests[0]).toMatchObject({
    input: {
      type: "message",
      text: "Bagaimana cara memeriksa status bantuan sosial?",
      attachmentIds: [],
    },
  });
  expect(consoleErrors).toEqual([]);
  await page.screenshot({ path: "/tmp/gemastik-gov-agent-cek-bansos.png" });
});

test("desktop Gov-Agent live runtime loads workspace snapshot per turn", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Apa syarat KTP?");
  await composer.press("Enter");
  await expect(dialog.getByText(/sumber resmi/i)).toBeVisible({ timeout: 30_000 });
  const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
  expect(conversationId).toBeTruthy();
});

test("desktop Gov-Agent version conflict with two pages", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  const pageB = await context.newPage();
  await pageB.goto("/");
  await pageB.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialogB = pageB.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialogB).toBeVisible();

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Pesan dari halaman A");
  await composer.press("Enter");
  await expect(page.getByText("Pesan dari halaman A")).toBeVisible({ timeout: 30_000 });

  const composerB = dialogB.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composerB.fill("Pesan dari halaman B");
  await composerB.press("Enter");

  await expect(dialogB.getByTestId("turn-error")).toBeVisible({ timeout: 15_000 });
  await expect(dialogB.getByRole("button", { name: /muat ulang/i })).toBeVisible();
  await dialogB.getByRole("button", { name: /muat ulang/i }).click();
  await expect(dialogB.getByText("Pesan dari halaman A")).toBeVisible({ timeout: 15_000 });
});

test("desktop Gov-Agent retry on one-shot network disconnect", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");

  let turnCount = 0;
  await page.route("**/api/gov-agent/conversations/**/turns", async (route) => {
    turnCount++;
    if (turnCount === 1) {
      await route.abort("connectionrefused");
    } else {
      await route.continue();
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Apa itu PBB?");
  await composer.press("Enter");

  await expect(dialog.getByTestId("message-error")).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByRole("button", { name: /coba lagi/i })).toBeVisible();

  await page.unroute("**/api/gov-agent/conversations/**/turns");

  await dialog.getByRole("button", { name: /coba lagi/i }).click();
  await expect(dialog.getByTestId("message-error")).toHaveCount(0, { timeout: 20_000 });
  await expect(dialog.getByText(/pajak|PBB/i)).toBeVisible({ timeout: 30_000 });
});

test("short laptop conversation resume", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await page.setViewportSize({ width: 1366, height: 768 });

  await page.goto("/");
  await expect(page).toHaveTitle(/Pemkab Bojonegoro/);

  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Cara bayar PBB online?");
  await composer.press("Enter");
  await expect(dialog.getByText(/sumber resmi/i)).toBeVisible({ timeout: 30_000 });

  const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
  expect(conversationId).toBeTruthy();

  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: /buka bantuan gov-agent/i }).click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("conversation-id")).toHaveAttribute("data-value", conversationId!, { timeout: 15_000 });

  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1366);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(768);
});

test("mobile conversation resume", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-chromium");
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();

  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill("Syarat bantuan sosial?");
  await composer.press("Enter");
  await expect(dialog.getByText(/sumber resmi/i)).toBeVisible({ timeout: 30_000 });

  const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
  expect(conversationId).toBeTruthy();

  await page.keyboard.press("Escape");
  await page.reload();
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: /buka bantuan gov-agent/i }).click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("conversation-id")).toHaveAttribute("data-value", conversationId!, { timeout: 15_000 });

  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);
  expect(consoleErrors).toEqual([]);
});
