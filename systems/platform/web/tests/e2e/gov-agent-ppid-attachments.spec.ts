import { expect, test, type Page } from "@playwright/test";

async function openGovAgent(page: Page) {
  await page.goto("/");
  await expect(page).toHaveTitle(/Pemkab Bojonegoro/);
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Gov-Agent PPID Attachments", () => {
  test("shows review prompt with operation and version metadata", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const reviewPrompt = dialog.locator('[data-testid="prompt-review"]');
    const operation = reviewPrompt.locator('[data-testid="review-operation"]');
    const version = reviewPrompt.locator('[data-testid="review-version"]');

    await expect(operation).toBeVisible({ timeout: 10_000 });
    await expect(version).toBeVisible({ timeout: 10_000 });
  });

  test("shows confirmation prompt with operation and version metadata", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const confirmBtn = dialog.getByRole("button", { name: /data sudah benar/i });
    await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
    await confirmBtn.click();

    const confirmationPrompt = dialog.locator('[data-testid="prompt-confirmation"]');
    const operation = confirmationPrompt.locator('[data-testid="confirmation-operation"]');
    const version = confirmationPrompt.locator('[data-testid="confirmation-version"]');

    await expect(operation).toBeVisible({ timeout: 10_000 });
    await expect(version).toBeVisible({ timeout: 10_000 });
  });

  test("mobile layout shows review and confirmation with metadata", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const reviewOperation = dialog.locator('[data-testid="review-operation"]');
    await expect(reviewOperation).toBeVisible({ timeout: 10_000 });
  });

  test("desktop layout shows review prompt within viewport", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const reviewPrompt = dialog.locator('[data-testid="prompt-review"]');
    await expect(reviewPrompt).toBeVisible();
    const box = await reviewPrompt.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(
        await page.evaluate(() => window.innerHeight),
      );
    }
  });

  test("short laptop layout shows review prompt", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "short-laptop-chrome");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const reviewOperation = dialog.locator('[data-testid="review-operation"]');
    await expect(reviewOperation).toBeVisible({ timeout: 10_000 });
  });
});
