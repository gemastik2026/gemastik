import { expect, test } from "@playwright/test";
import {
  platformE2EEnabled,
  withPlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(
  !platformE2EEnabled(),
  "Requires RUN_PLATFORM_E2E=true, confirmed Supabase credentials, and cleanup authorization",
);

test("publishes a SKILL.md-only package and keeps the public Gov-Agent entrypoint available", async ({ page }) => {
  await withPlatformFixture(async (fixture) => {
    const name = `progressive-disclosure-${fixture.tag}`;
    const skill = await fixture.createProgressiveDisclosureSkill({
      name,
      description: "Skill fixture dengan paket SKILL.md saja.",
      instructions: "Gunakan instruksi fixture ini saat permintaan warga cocok.",
      resources: [],
    });

    const revision = await fixture.admin
      .from("skill_package_files")
      .select("path,mime_type,byte_size")
      .eq("revision_id", skill.revisionId);
    expect(revision.error).toBeNull();
    expect(revision.data).toEqual([
      expect.objectContaining({ path: "SKILL.md", mime_type: "text/markdown" }),
    ]);

    const published = await fixture.admin
      .from("skills")
      .select("publication_status,package_revision_id")
      .eq("id", skill.skillId)
      .single();
    expect(published.error).toBeNull();
    expect(published.data.publication_status).toBe("published");
    expect(published.data.package_revision_id).toBe(skill.revisionId);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "PEMKAB BOJONEGORO" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Tanyakan layanan publik" })).toBeVisible();
  });
});
