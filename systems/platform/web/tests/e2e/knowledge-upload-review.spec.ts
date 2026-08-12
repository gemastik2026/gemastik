import { expect, test, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  withPlatformFixture,
  waitForSourceStatus,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });

test.describe("knowledge upload and review", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );

  test("workspace knowledge portals expose no owner filter or selector", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await page.goto(`${base}/knowledge`);
      await expect(page.getByRole("heading", { name: "Knowledge Items" })).toBeVisible();
      await expect(page.getByLabel("Pemilik")).toHaveCount(0);

      await page.goto(`${base}/knowledge/web-scraping`);
      await expect(page.getByRole("heading", { name: "Scrape Jobs" })).toBeVisible();
      await expect(page.getByLabel("Pemilik")).toHaveCount(0);
    });
  });

  test("uploads a text fixture, approves the review, then edits from the detail once", async ({
    page,
  }, testInfo) => {
    // This journey needs the REAL parse pipeline: the local Supabase stack plus
    // the knowledge worker must be running so the parse_document job completes
    // and the draft reaches awaiting_review. The lifecycle fixture simulates
    // indexing only, so it cannot drive the parse stage.
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      const title = `Review ${fixture.tag}`;
      await page.goto(`${base}/knowledge`);
      await page.getByRole("button", { name: "Tambah sumber" }).click();
      await page.getByLabel("Judul sumber").fill(title);
      await page.getByLabel("File sumber").setInputFiles(fixture.files.txt);
      await page.getByRole("button", { name: "Tambahkan sumber" }).click();
      await expect(page.getByRole("dialog", { name: "Tambahkan sumber" })).toHaveCount(0);

      // The real parse worker must transition the batch to awaiting_review.
      await expect.poll(async () => {
        const source = await fixture.admin.from("knowledge_sources")
          .select("id,status")
          .eq("institution_id", institutionId)
          .eq("title", title)
          .maybeSingle();
        if (source.error || !source.data) return "missing";
        return source.data.status;
      }, { timeout: 120_000, intervals: [2_000, 5_000] }).toBe("awaiting_review");

      const source = await fixture.admin.from("knowledge_sources")
        .select("id")
        .eq("institution_id", institutionId)
        .eq("title", title)
        .single();
      if (source.error || !source.data) throw source.error ?? new Error("source missing");
      const sourceId = source.data.id;
      const detailUrl = `${base}/knowledge/${sourceId}`;

      await page.goto(detailUrl);
      await expect(page.getByText("Menunggu hasil parser")).toBeVisible();
      await page.getByRole("link", { name: "Tinjau hasil parser" }).click();

      await expect(page.getByLabel("Markdown hasil parsing")).toBeVisible();
      await page.getByRole("button", { name: /Setujui versi 1 lalu indeks/ }).click();

      await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
      await page.goto(detailUrl);

      await expect(page.getByLabel("Judul Knowledge")).toHaveValue(title);
      await expect(page.getByLabel("Markdown Knowledge")).toContainText(/Layanan|layanan/i);
      await page.getByLabel("Markdown Knowledge").fill("# Hasil suntingan\n");
      await page.getByRole("button", { name: "Simpan & indeks ulang" }).click();
      await expect(page.getByText(/Mengindeks versi \d+/)).toBeVisible();
      await waitForSourceStatus(page, title, "Siap");
      await page.screenshot({
        path: `/tmp/knowledge-upload-review-${testInfo.project.name}.png`,
        fullPage: true,
      });
    });
  });
});

async function createInstitutionAndMembership(
  page: Page,
  fixture: PlatformFixture,
): Promise<{ base: string; institutionId: string }> {
  const name = `Review Tenant ${fixture.tag}`;
  const slug = `review-${fixture.tag}`;
  await login(page, fixture.emails.platform);
  await page.goto("/platform/institutions");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(name);
  await page.getByLabel("Slug").fill(slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  const institution = await fixture.admin.from("institutions")
    .select("id")
    .eq("slug", slug)
    .single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await page.getByRole("link", { name }).click();
  await page.getByLabel("Email admin instansi").fill(fixture.emails.tenantA);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  const invitation = await fixture.admin.from("invitations")
    .select("id")
    .eq("institution_id", institution.data.id)
    .eq("email", fixture.emails.tenantA)
    .single();
  if (invitation.error) throw invitation.error;
  await fixture.bridgeInvitation(invitation.data.id, fixture.emails.tenantA);
  return { base: `/workspace/${slug}`, institutionId: institution.data.id };
}
