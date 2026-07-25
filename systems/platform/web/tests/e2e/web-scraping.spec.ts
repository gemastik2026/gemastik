import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(
    scan.violations.filter(({ impact }) =>
      impact === "serious" || impact === "critical"
    ),
  ).toEqual([]);
}

async function createInstitutionAndMembership(
  page: Page,
  fixture: PlatformFixture,
) {
  const name = `Scraping Tenant ${fixture.tag}`;
  const slug = `scraping-${fixture.tag}`;
  await login(page, fixture.emails.platform);
  await page.goto("/platform");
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

async function addCollectionValue(
  page: Page,
  inputLabel: string,
  addButton: string,
  value: string,
) {
  await page.getByLabel(inputLabel).fill(value);
  await page.getByRole("button", { name: addButton }).click();
  await expect(page.getByText(value, { exact: true })).toBeVisible();
}

async function fillConfiguration(
  page: Page,
  base: string,
  input: typeof cases[number],
) {
  await page.goto(`${base}/knowledge/web-scraping/new`);
  await expect(page.getByText(/target agent/i)).toHaveCount(0);
  await page.getByRole("radio", { name: input.label }).click();
  await page.getByLabel("Name").fill(input.name);

  if ("urls" in input) {
    for (const url of input.urls) {
      await addCollectionValue(page, "Explicit URLs", "Add URL", url);
    }
  } else {
    await page.getByLabel("Seed URL").fill(input.url);
  }
  await page.getByRole("button", { name: "Continue" }).click();

  await addCollectionValue(
    page,
    "Allowed domains",
    "Add domain",
    "example.go.id",
  );
  await page.getByRole("button", { name: "Continue" }).click();

  if ("maxItems" in input) {
    await page.getByLabel("Maximum items").fill(input.maxItems);
  }
  if ("maxPages" in input) {
    await page.getByLabel("Maximum pages").fill(input.maxPages);
  }
  if ("maxDepth" in input) {
    await page.getByLabel("Maximum depth").fill(input.maxDepth);
  }
  if ("schedule" in input) {
    await page.getByLabel("Schedule").fill(input.schedule);
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", {
    name: "Review configuration",
  })).toBeVisible();
}

const cases = [
  { label: "Scrape", name: "E2E Scrape", url: "https://example.go.id/scrape" },
  {
    label: "Batch Scrape",
    name: "E2E Batch",
    urls: [
      "https://example.go.id/batch-1",
      "https://example.go.id/batch-2",
    ],
    maxItems: "2",
  },
  {
    label: "Map",
    name: "E2E Map",
    url: "https://example.go.id/map",
    maxPages: "10",
  },
  {
    label: "Crawl",
    name: "E2E Crawl",
    url: "https://example.go.id/crawl",
    maxDepth: "2",
    schedule: "0 8 * * *",
  },
] as const;

test.describe("workspace web scraping configuration wizard", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );

  test("creates all four configurations with the workspace agent", async ({
    page,
  }, testInfo) => {
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(
        page,
        fixture,
      );
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await page.goto(`${base}/agent`);
      await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
      await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);

      for (const [index, input] of cases.entries()) {
        await fillConfiguration(page, base, input);
        await expect(page.getByText(/invalid uuid/i)).toHaveCount(0);

        if (index === 0) {
          await expectAccessible(page);
          expect(await page.evaluate(
            () => document.documentElement.scrollWidth
              <= document.documentElement.clientWidth,
          )).toBe(true);
          await page.screenshot({
            path: `/tmp/workspace-web-scraping-${testInfo.project.name}.png`,
            fullPage: true,
          });
        }

        await page.getByRole("button", {
          name: "Create configuration",
        }).click();
        await expect(page).toHaveURL(
          new RegExp(`${base}/knowledge/web-scraping$`),
        );
        await expect(page.getByText(input.name, { exact: true })).toBeVisible();
      }

      const stored = await (fixture.admin as never as {
        from(t: string): {
          select(c: string): {
            eq(c: string, v: unknown): {
              in(c: string, v: readonly unknown[]): Promise<{ data: unknown; error: unknown }>
            }
          }
        }
      }).from("web_scrape_configs")
        .select("name,target_agent_id")
        .eq("institution_id", institutionId)
        .in("name", cases.map(({ name }) => name));
      expect(stored.error).toBeNull();
      const rows = stored.data as Array<Record<string, unknown>> | null;
      expect(rows).toHaveLength(4);
      expect(new Set(rows?.map((row) => row.target_agent_id)).size).toBe(1);
    });
  });
});

test.describe("Firecrawl scraping worker", () => {
  test.skip(!process.env.RUN_FIRECRAWL_E2E, "RUN_FIRECRAWL_E2E not set");

  test("rejects unbounded Crawl configuration", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Unbounded Crawl");
    await page.fill('[name="seedUrls"]', "https://example.go.id/crawl");
    await page.selectOption('[name="operation"]', "crawl");
    await page.fill('[name="maxPages"]', "0");
    await page.click('[data-testid="save-config"]');
    await expect(page.locator('[data-testid="config-error"]')).toBeVisible();
  });

  test("Map operation selects discoveries and triggers batch run", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Map Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita");
    await page.selectOption('[name="operation"]', "map");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="discovery-results"]');
    await page.click('[data-testid="select-all"]');
    await page.click('[data-testid="batch-selected"]');
    await expect(page.locator('[data-testid="batch-progress"]')).toBeVisible();
  });

  test("Crawl + schedule sync sees only new content", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Sync Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita");
    await page.selectOption('[name="operation"]', "crawl");
    await page.fill('[name="maxPages"]', "5");
    await page.fill('[name="scheduleCron"]', "0 */6 * * *");
    await page.click('[data-testid="save-config"]');

    await page.click('[data-testid="sync-now"]');
    await page.waitForSelector('[data-testid="sync-results"]');
    await expect(page.locator('[data-testid="new-items-count"]')).toHaveText(/\d+/);
  });

  test("rescrape unchanged FAQ produces no candidate revision", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "FAQ Monitor");
    await page.fill('[name="seedUrls"]', "https://example.go.id/layanan/faq");
    await page.selectOption('[name="operation"]', "scrape");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    const candidatesBefore = await page.locator('[data-testid="candidate-count"]').textContent();
    await page.click('[data-testid="rerun-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');
    const candidatesAfter = await page.locator('[data-testid="candidate-count"]').textContent();
    expect(candidatesAfter).toBe(candidatesBefore);
  });

  test("changed FAQ produces candidate revision", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "FAQ Change Detection");
    await page.fill('[name="seedUrls"]', "https://example.go.id/layanan/faq");
    await page.selectOption('[name="operation"]', "scrape");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    await page.evaluate(() =>
      fetch("http://localhost:4100/__control/faq", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-control-token": "e2e-test-token" },
        body: JSON.stringify({ body: "<p>Updated FAQ content</p>" }),
      })
    );

    await page.click('[data-testid="rerun-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');
    await expect(page.locator('[data-testid="change-label"]')).toHaveText("changed");
  });

  test("previews HTML, PDF, image, and Office evidence", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Evidence Preview");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita/1");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    await page.click('[data-testid="candidate-item"]');
    const preview = page.locator('[data-testid="evidence-preview"]');
    await expect(preview).toBeVisible();

    for (const tab of ["html", "pdf", "image", "office"]) {
      await page.click(`[data-testid="preview-tab-${tab}"]`);
      await page.waitForSelector(`[data-testid="preview-content-${tab}"]`);
    }
  });

  test("Keep action serves scraped content", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Keep Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita/2");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    await page.click('[data-testid="candidate-item"]');
    await page.click('[data-testid="action-keep"]');
    await expect(page.locator('[data-testid="content-published"]')).toBeVisible();
  });

  test("Discard, Reprocess, and Retry per-candidate actions", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Action Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita/3");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    await page.click('[data-testid="candidate-item"]');
    const candidatesTable = page.locator('[data-testid="candidates-table"]');

    await page.click('[data-testid="action-discard"]');
    await expect(candidatesTable.locator('[data-testid="candidate-state"]')).toHaveText("discarded");

    await page.click('[data-testid="action-reprocess"]');
    await expect(candidatesTable.locator('[data-testid="candidate-state"]')).toHaveText("processing");

    await page.click('[data-testid="action-retry"]');
    await expect(candidatesTable.locator('[data-testid="candidate-state"]')).toHaveText("fetching");
  });

  test("cancels an active crawl", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Cancel Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita");
    await page.selectOption('[name="operation"]', "crawl");
    await page.fill('[name="maxPages"]', "100");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');

    await page.click('[data-testid="cancel-run"]');
    await expect(page.locator('[data-testid="run-status"]')).toHaveText("cancelled");
  });

  test("bulk operation progress survives page reload", async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Bulk Progress Test");
    await page.fill('[name="seedUrls"]', "https://example.go.id/berita");
    await page.click('[data-testid="save-config"]');
    await page.click('[data-testid="run-config"]');
    await page.waitForSelector('[data-testid="run-complete"]');

    await page.click('[data-testid="bulk-select"]');
    await page.click('[data-testid="bulk-action"]');
    await page.waitForSelector('[data-testid="bulk-progress"]');

    const progressText = await page.locator('[data-testid="bulk-progress"]').textContent();
    await page.reload();
    await page.waitForSelector('[data-testid="bulk-progress"]');
    await expect(page.locator('[data-testid="bulk-progress"]')).toHaveText(progressText!);
  });
});
