import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("management accessibility", () => {
  const routes = [
    "/platform",
    "/platform/institutions",
    "/platform/health",
    "/platform/skills",
    "/platform/audit",
  ];

  for (const route of routes) {
    test(`${route} has no critical or serious axe violations`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const scan = await new AxeBuilder({ page }).analyze();
      expect(
        scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
      ).toEqual([]);
    });
  }

  test("skip link is first focusable element", async ({ page }) => {
    await page.goto("/platform");
    await page.keyboard.press("Tab");
    await expect(page.locator(".management-skip-link")).toBeFocused();
  });
});
