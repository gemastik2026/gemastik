import { expect, test } from "@playwright/test";

test.skip(!process.env.RUN_FIRECRAWL_E2E, "RUN_FIRECRAWL_E2E not set");

test.describe("web scraping admin", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/admin/firecrawl");
    await page.waitForSelector('[data-testid="scrape-configs"]');
  });

  test("creates Scrape, Batch, Map, and Crawl configurations", async ({ page }) => {
    for (const operation of ["scrape", "batch_scrape", "map", "crawl"] as const) {
      await page.click('[data-testid="create-config"]');
      await page.fill('[name="name"]', `Test ${operation}`);
      await page.fill('[name="seedUrls"]', `https://example.go.id/${operation}`);
      await page.selectOption('[name="operation"]', operation);
      await page.click('[data-testid="save-config"]');
      await expect(page.locator(`text=Test ${operation}`)).toBeVisible();
    }
  });

  test("rejects unbounded Crawl configuration", async ({ page }) => {
    await page.click('[data-testid="create-config"]');
    await page.fill('[name="name"]', "Unbounded Crawl");
    await page.fill('[name="seedUrls"]', "https://example.go.id/crawl");
    await page.selectOption('[name="operation"]', "crawl");
    await page.fill('[name="maxPages"]', "0");
    await page.click('[data-testid="save-config"]');
    await expect(page.locator('[data-testid="config-error"]')).toBeVisible();
  });

  test("Map operation selects discoveries and triggers batch run", async ({ page }) => {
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
