import { expect, test } from "@playwright/test";

test.describe("management visual regression", () => {
  test("platform health page", async ({ page }) => {
    await page.goto("/platform/health");
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveScreenshot({ maxDiffPixelRatio: 0.01 });
  });

  test("platform skills page", async ({ page }) => {
    await page.goto("/platform/skills");
    await page.waitForLoadState("networkidle");
    await expect(page).toHaveScreenshot({ maxDiffPixelRatio: 0.01 });
  });
});
