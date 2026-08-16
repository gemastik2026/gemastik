import { expect, test } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  withPlatformFixture,
} from "./helpers/platform-fixture";

test.describe("Skill Creator and manual route separation", () => {
  test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

  test("manual create remains a full-page Skill Studio", async ({ page }) => {
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/new");

      await expect(page).toHaveURL(/\/platform\/skills\/new$/);
      await expect(page.getByRole("heading", { name: "Skill Studio" })).toBeVisible();
      await expect(page.getByLabel("Edit SKILL.md")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toHaveCount(0);
    });
  });

  test("Creator create is autopilot-only and has no manual editor controls", async ({ page }) => {
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await page.goto("/platform/skills/creator/new");

      await expect(page).toHaveURL(/\/platform\/skills\/creator\/new$/);
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await expect(page.getByText("Membuat Skill baru")).toBeVisible();
      await expect(page.getByRole("radio")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Editor manual" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Tambah file" })).toHaveCount(0);
      await expect(page.getByLabel("Instruksi untuk AI")).toBeVisible();
    });
  });

  test("an existing Skill has separate manual and Creator edit routes", async ({ page }) => {
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const created = await fixture.createPlatformSkill({
        name: `route-separation-${fixture.tag}`,
        published: false,
      });

      await page.goto(`/platform/skills/${created.skillId}`);
      await expect(page).toHaveURL(new RegExp(`/platform/skills/${created.skillId}$`));
      await expect(page.getByRole("heading", { name: "Skill Studio" })).toBeVisible();
      await expect(page.getByLabel("Edit SKILL.md")).toBeVisible();

      await page.goto(`/platform/skills/creator/${created.skillId}`);
      await expect(page).toHaveURL(new RegExp(`/platform/skills/creator/${created.skillId}$`));
      await expect(page.getByRole("heading", { name: "Skill Creator" })).toBeVisible();
      await expect(page.getByText("Mengedit Skill existing")).toBeVisible();
      await expect(page.getByRole("radio")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Editor manual" })).toHaveCount(0);
      await expect(page.getByLabel("Instruksi untuk AI")).toBeVisible();
    });
  });

  test("collection exposes manual and Creator links as distinct actions", async ({ page }) => {
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      const name = `collection-route-${fixture.tag}`;
      await fixture.createPlatformSkill({
        name,
        published: false,
      });

      await page.goto("/platform/skills");
      await expect(page.getByRole("button", { name: "Tambah Skill" })).toHaveAttribute(
        "href",
        "/platform/skills/new",
      );
      await expect(page.getByRole("button", { name: "Skill Creator" })).toHaveAttribute(
        "href",
        "/platform/skills/creator/new",
      );

      const row = page.getByRole("row").filter({ hasText: name });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: /Buka tindakan/ }).click();
      await expect(page.getByRole("menuitem", { name: "Buka", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Buka di Skill Creator" })).toBeVisible();
    });
  });
});
