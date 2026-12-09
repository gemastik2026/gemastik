import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  queryTable,
  withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(
    scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
  ).toEqual([]);
}

async function createInstitutionAndMembership(page: Page, fixture: PlatformFixture) {
  const name = `Scraping Tenant ${fixture.tag}`;
  const slug = `scraping-${fixture.tag}`;
  await login(page, fixture.emails.platform);
  await page.goto("/platform/institutions");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(name);
  await page.getByLabel("Slug").fill(slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  const institution = await fixture.admin
    .from("institutions")
    .select("id")
    .eq("slug", slug)
    .single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await fixture.createInstitutionAdmin(fixture.emails.tenantA, institution.data.id);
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

type ScrapeWizardInput = {
  label: "Scrape" | "Batch Scrape" | "Map" | "Crawl";
  name: string;
  url?: string;
  urls?: readonly string[];
  maxItems?: string;
  maxPages?: string;
  maxDepth?: string;
  schedule?: string;
  jsRendered?: boolean;
};

async function fillConfiguration(page: Page, base: string, input: ScrapeWizardInput) {
  await page.goto(`${base}/knowledge/web-scraping/new`);
  await expect(page.getByText(/target agent/i)).toHaveCount(0);
  await page.getByRole("radio", { name: input.label }).click();
  await page.getByLabel("Name").fill(input.name);

  if (input.urls) {
    for (const url of input.urls) {
      await addCollectionValue(page, "Explicit URLs", "Add", url);
    }
  } else {
    await page.getByLabel("Seed URL").fill(input.url ?? "");
  }
  await page.getByRole("button", { name: "Continue" }).click();

  await addCollectionValue(
    page,
    "Allowed domains",
    "Add",
    new URL(input.urls?.[0] ?? input.url ?? "").hostname,
  );
  await page.getByRole("button", { name: "Continue" }).click();

  if (input.maxItems) {
    await page.getByLabel("Maximum items").fill(input.maxItems);
  }
  if (input.maxPages) {
    await page.getByLabel("Maximum pages").fill(input.maxPages);
  }
  if (input.maxDepth) {
    await page.getByLabel("Maximum depth").fill(input.maxDepth);
  }
  if (input.schedule) {
    await page.getByLabel("Schedule").fill(input.schedule);
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Review configuration",
    }),
  ).toBeVisible();
}

const cases = [
  { label: "Scrape", name: "E2E Scrape", url: "https://example.go.id/scrape" },
  {
    label: "Batch Scrape",
    name: "E2E Batch",
    urls: ["https://example.go.id/batch-1", "https://example.go.id/batch-2"],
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
  {
    label: "Scrape",
    name: "E2E JS Scrape",
    url: "https://example.go.id/javascript",
  },
] as const satisfies readonly ScrapeWizardInput[];

test.describe("workspace web scraping configuration wizard", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );

  test("creates all four configurations for the workspace", async ({ page }, testInfo) => {
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await page.goto(`${base}/skills`);
      await expect(page.getByRole("heading", { name: "Skills" })).toBeVisible();

      for (const [index, input] of cases.entries()) {
        await fillConfiguration(page, base, input);
        await expect(page.getByText(/invalid uuid/i)).toHaveCount(0);

        if (index === 0) {
          await expectAccessible(page);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: `/tmp/workspace-web-scraping-${testInfo.project.name}.png`,
            fullPage: true,
          });
        }

        await page
          .getByRole("button", {
            name: "Create configuration",
          })
          .click();
        await expect(page).toHaveURL(new RegExp(`${base}/knowledge/web-scraping$`));
        await expect(page.getByText(input.name, { exact: true })).toBeVisible();
      }

      const stored = await (
        fixture.admin as never as {
          from(t: string): {
            select(c: string): {
              eq(
                c: string,
                v: unknown,
              ): {
                in(c: string, v: readonly unknown[]): Promise<{ data: unknown; error: unknown }>;
              };
            };
          };
        }
      )
        .from("web_scrape_configs")
        .select("name,target_agent_id")
        .eq("institution_id", institutionId)
        .in(
          "name",
          cases.map(({ name }) => name),
        );
      expect(stored.error).toBeNull();
      const rows = stored.data as Array<Record<string, unknown>> | null;
      expect(rows).toHaveLength(5);
      expect(new Set(rows?.map((row) => row.target_agent_id)).size).toBe(1);
    });
  });
});

// These pre-workspace routes were removed. Keep the historical scenarios
// skipped so RUN_FIRECRAWL_E2E runs only the supported workspace journey.
test.describe("platform scrape collection owner filter", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );

  test("renders the Platform owner filter and workspace omits it", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture(async (fixture) => {
      await login(page, fixture.emails.platform);
      await createInstitutionAndMembership(page, fixture);
      await page.goto("/platform/knowledge/web-scraping");
      await expect(page.getByLabel("Pemilik")).toBeVisible();

      const { base } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await page.goto(`${base}/knowledge/web-scraping`);
      await expect(page.getByLabel("Pemilik")).toHaveCount(0);
    });
  });
});

test.describe.skip("legacy Firecrawl admin routes", () => {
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
      }),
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
    await expect(candidatesTable.locator('[data-testid="candidate-state"]')).toHaveText(
      "discarded",
    );

    await page.click('[data-testid="action-reprocess"]');
    await expect(candidatesTable.locator('[data-testid="candidate-state"]')).toHaveText(
      "processing",
    );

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

const fixtureOrigin = "http://fixture.e2e.test:4100";

function scrapingJourneyEnabled() {
  return (
    platformE2EEnabled() &&
    process.env.RUN_FIRECRAWL_E2E === "true" &&
    process.env.NODE_ENV === "test" &&
    process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN === fixtureOrigin
  );
}

async function waitForTerminalRun(
  fixture: PlatformFixture,
  configId: string,
  trigger: "manual" | "map_selection",
) {
  let runId = "";
  await expect
    .poll(
      async () => {
        const result = await queryTable(fixture.admin, "web_scrape_runs")
          .select("id,state")
          .eq("config_id", configId)
          .eq("trigger", trigger)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (result.error) throw result.error;
        runId = result.data?.id ?? "";
        return result.data?.state ?? "missing";
      },
      { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
    )
    .toMatch(/^(completed|completed_with_errors)$/);
  return runId;
}

async function waitForCandidate(fixture: PlatformFixture, runId: string, marker: string) {
  let candidate: { id: string; canonical_url: string } | null = null;
  await expect
    .poll(
      async () => {
        const result = await fixture.admin
          .from("web_scrape_item_revisions")
          .select("id,canonical_url,state")
          .eq("run_id", runId)
          .ilike("canonical_url", `%${marker}%`)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (result.error) throw result.error;
        candidate = result.data
          ? { id: result.data.id, canonical_url: result.data.canonical_url }
          : null;
        return result.data?.state ?? "missing";
      },
      { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
    )
    .toBe("ready_for_review");
  const readyCandidate = candidate as { id: string; canonical_url: string } | null;
  if (!readyCandidate) throw new Error(`No candidate was created for ${marker}`);
  return readyCandidate;
}

async function createAndRun(
  page: Page,
  fixture: PlatformFixture,
  base: string,
  input: ScrapeWizardInput,
) {
  await fillConfiguration(page, base, input);
  await page.getByRole("button", { name: "Create configuration" }).click();
  await expect(page.getByText(input.name, { exact: true })).toBeVisible();
  const config = await queryTable(fixture.admin, "web_scrape_configs")
    .select("id")
    .eq("name", input.name)
    .single();
  if (config.error) throw config.error;
  await page
    .getByRole("row", { name: new RegExp(input.name) })
    .getByRole("button", { name: "Run" })
    .click();
  return config.data.id;
}

async function verifyGovAgentRetrieval(
  page: Page,
  fixture: PlatformFixture,
  marker: string,
  sourceId: string,
) {
  await page.context().clearCookies();
  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
  await composer.fill(`Temukan MARKER:${marker} dan sebutkan sumbernya.`);
  await composer.press("Enter");
  await expect(
    dialog.getByTestId("gov-agent-message").last().getByText(new RegExp(marker, "i")),
  ).toBeVisible({ timeout: 90_000 });
  const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
  expect(conversationId).toBeTruthy();
  await expect
    .poll(
      async () => {
        const message = await fixture.admin
          .from("agent_messages")
          .select("citations")
          .eq("conversation_id", conversationId!)
          .eq("role", "assistant")
          .order("ordinal", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (message.error) throw message.error;
        const citations = Array.isArray(message.data?.citations) ? message.data.citations : [];
        return citations.some(
          (citation) =>
            typeof citation === "object" &&
            citation !== null &&
            (citation as Record<string, unknown>).sourceId === sourceId,
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect
    .poll(async () => {
      const mappings = await fixture.admin
        .from("lightrag_document_mappings")
        .select("id,state")
        .eq("source_id", sourceId)
        .eq("state", "serving");
      if (mappings.error) throw mappings.error;
      return mappings.data.length;
    })
    .toBeGreaterThan(0);
}

test.describe("Scrape to knowledgebase E2E", () => {
  test.skip(
    !scrapingJourneyEnabled(),
    "Requires confirmed development stack, Firecrawl fixture, and NODE_ENV=test.",
  );

  test("Scrape, Batch Scrape, Map → Batch Scrape, and Crawl publish independently", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop-chromium",
      "The fixture journey is serial desktop Chromium only.",
    );
    await withPlatformFixture(async (fixture) => {
      const workers = await fixture.admin
        .from("web_scrape_workers")
        .select("worker_id,last_heartbeat_at")
        .order("last_heartbeat_at", { ascending: false })
        .limit(1);
      expect(workers.error).toBeNull();
      expect(workers.data?.length).toBeGreaterThan(0);
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      const markerBase = `scrape-kb-${fixture.tag}`.toLowerCase();
      const journeys = [
        {
          operation: "Scrape",
          label: "Scrape",
          name: `E2E scrape ${fixture.tag}`,
          url: `${fixtureOrigin}/e2e/${markerBase}-scrape/scrape`,
        },
        {
          operation: "Batch Scrape",
          label: "Batch Scrape",
          name: `E2E batch ${fixture.tag}`,
          urls: [
            `${fixtureOrigin}/e2e/${markerBase}-batch/batch-a`,
            `${fixtureOrigin}/e2e/${markerBase}-batch/batch-b`,
          ],
          maxItems: "2",
        },
        {
          operation: "Map",
          label: "Map",
          name: `E2E map ${fixture.tag}`,
          url: `${fixtureOrigin}/e2e/${markerBase}-map/map`,
          maxPages: "10",
        },
        {
          operation: "Crawl",
          label: "Crawl",
          name: `E2E crawl ${fixture.tag}`,
          url: `${fixtureOrigin}/e2e/${markerBase}-crawl/crawl`,
          maxPages: "2",
          maxDepth: "1",
          schedule: "0 8 * * *",
        },
        {
          operation: "Scrape",
          label: "Scrape",
          name: `E2E JS ${fixture.tag}`,
          url: `${fixtureOrigin}/e2e/${markerBase}-javascript/javascript`,
          jsRendered: true,
        },
      ] as const;
      const evidence: Array<Record<string, string>> = [];

      for (const journey of journeys) {
        const configId = await createAndRun(page, fixture, base, journey);
        let runId = await waitForTerminalRun(fixture, configId, "manual");
        const wizardInput = journey as ScrapeWizardInput;
        let marker = new URL(wizardInput.urls?.[0] ?? wizardInput.url ?? "").pathname.split("/")[2];
        if (journey.operation === "Map") {
          await page.goto(`${base}/knowledge/web-scraping/results`);
          const selectedUrl = `${fixtureOrigin}/e2e/${markerBase}-map/batch-a`;
          await page.getByLabel(selectedUrl).check();
          await page.getByRole("button", { name: "Batch Scrape selected" }).click();
          runId = await waitForTerminalRun(fixture, configId, "map_selection");
          marker = `${markerBase}-map`;
        }
        const candidate = await waitForCandidate(fixture, runId, marker);

        if (wizardInput.jsRendered) {
          await expect
            .poll(
              async () => {
                const rev = await fixture.admin
                  .from("web_scrape_item_revisions")
                  .select("normalized_storage_key")
                  .eq("id", candidate.id)
                  .single();
                if (rev.error) throw rev.error;
                const storageKey = rev.data?.normalized_storage_key;
                if (!storageKey) return "";
                const { data } = await fixture.admin.storage
                  .from("web-scrape-files")
                  .download(storageKey);
                if (!data) return "";
                return new TextDecoder().decode(await data.arrayBuffer());
              },
              { timeout: 60_000, intervals: [1_000, 2_000, 5_000] },
            )
            .toContain(`MARKER:${marker}:javascript-rendered`);
        }

        // A ready candidate is intentionally not yet a serving knowledge source.
        const beforeKeep = await fixture.admin
          .from("knowledge_sources")
          .select("id", { count: "exact", head: true })
          .eq("institution_id", institutionId)
          .eq("source_url", candidate.canonical_url);
        expect(beforeKeep.count ?? 0).toBe(0);

        await page.goto(`${base}/knowledge/web-scraping/results`);
        const row = page.getByRole("row").filter({ hasText: candidate.canonical_url });
        await row.locator('input[type="checkbox"]').check();
        await page.getByRole("button", { name: "Keep" }).click();
        await expect
          .poll(
            async () => {
              const result = await fixture.admin
                .from("web_scrape_item_revisions")
                .select("state,promoted_revision_id")
                .eq("id", candidate.id)
                .single();
              if (result.error) throw result.error;
              return result.data.state;
            },
            { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toBe("kept");

        const source = await fixture.admin
          .from("knowledge_sources")
          .select("id,active_revision_id,status,serving_state")
          .eq("institution_id", institutionId)
          .eq("source_url", candidate.canonical_url)
          .single();
        expect(source.error).toBeNull();
        if (!source.data) throw new Error("Promoted source was not found.");
        expect(source.data).toMatchObject({ status: "ready", serving_state: "serving" });
        await page.goto(`${base}/knowledge`);
        await expect(page.getByText(candidate.canonical_url, { exact: true })).toBeVisible();
        await verifyGovAgentRetrieval(page, fixture, marker, source.data.id);
        evidence.push({
          configId,
          runId,
          candidateId: candidate.id,
          revisionId: source.data.active_revision_id!,
          marker,
          query: `MARKER:${marker}`,
        });
      }
      await testInfo.attach("scrape-knowledgebase-summary.json", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
    });
  });
});

const lifecycleFixtureUrls = {
  allFormats: `${fixtureOrigin}/e2e/lifecycle-all-formats/all-formats`,
  mixedCrawl: `${fixtureOrigin}/e2e/lifecycle-mixed/crawl`,
  mixedBad: `${fixtureOrigin}/e2e/lifecycle-mixed/mixed-bad`,
  failOnce: `${fixtureOrigin}/e2e/lifecycle-retry/fail-once`,
  mapSource: `${fixtureOrigin}/e2e/lifecycle-map/map`,
  paged: `${fixtureOrigin}/e2e/lifecycle-pagination/paged`,
};

const CANARY_OPTION = "#secret-selector-7241";

async function openScrapeJobs(page: Page, base: string) {
  await page.goto(`${base}/knowledge/web-scraping`);
  await expect(page.getByRole("heading", { name: "Scrape Jobs" })).toBeVisible();
}

async function submitScrape(page: Page, url: string) {
  await page.getByRole("tab", { name: "Scrape" }).click();
  await page.getByLabel("Public URL").fill(url);
  await page.getByRole("button", { name: "Start job" }).click();
}

async function expectJobState(page: Page, state: string) {
  await expect(page.getByText(state.replaceAll("_", " "), { exact: true })).toBeVisible({
    timeout: 120_000,
  });
}

async function approveVisibleResults(page: Page) {
  const reviewable = page.getByRole("checkbox", { name: /select result/i });
  await expect(reviewable.first()).toBeVisible({ timeout: 120_000 });
  while (await reviewable.count()) {
    for (const check of await reviewable.all()) await check.check();
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(reviewable).toHaveCount(0, { timeout: 120_000 });
  }
}

async function assertNoCanariesInBrowserStorage(page: Page) {
  const storage = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  );
  for (const value of [
    CANARY_OPTION,
    "SCRAPED_BODY_CANARY_9337",
    "request_options",
    "candidate_workspace_key",
    "firecrawl_job_id",
  ]) {
    expect(storage).not.toContain(value);
  }
}

test.describe("Secure scrape job lifecycles", () => {
  test.skip(
    !scrapingJourneyEnabled(),
    "Requires confirmed development stack, Firecrawl fixture, and NODE_ENV=test.",
  );

  test("Scrape review, index, publish, and unpublish", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await openScrapeJobs(page, base);
      await submitScrape(page, lifecycleFixtureUrls.allFormats);
      await expectJobState(page, "needs_review");
      await assertNoCanariesInBrowserStorage(page);
      await approveVisibleResults(page);
      await expectJobState(page, "completed");
      await expect
        .poll(
          async () => {
            const job = await fixture.admin
              .from("web_scrape_jobs")
              .select("options_purged_at")
              .eq("institution_id", institutionId)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            return job.data?.options_purged_at;
          },
          { timeout: 120_000 },
        )
        .not.toBeNull();

      const item = await fixture.admin
        .from("knowledge_sources")
        .select("id")
        .eq("institution_id", institutionId)
        .eq("kind", "web")
        .eq("serving_state", "not_serving")
        .single();
      expect(item.error).toBeNull();
      await page.goto(`${base}/knowledge/${item.data!.id}`);
      await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
      await assertNoCanariesInBrowserStorage(page);
      await page.getByRole("button", { name: "Unpublish" }).click();
      await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
    });
  });

  test("Failed Scrape retries without options UI then purges", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      // Fail-once content: the first attempt fails, Retry succeeds without
      // ever showing the options UI.
      await openScrapeJobs(page, base);
      await submitScrape(page, lifecycleFixtureUrls.failOnce);
      await expectJobState(page, "failed");
      await assertNoCanariesInBrowserStorage(page);
      await page.getByRole("button", { name: "Retry" }).click();
      await expectJobState(page, "needs_review");
      await approveVisibleResults(page);
      await expectJobState(page, "completed");
      await expect
        .poll(
          async () => {
            const job = await fixture.admin
              .from("web_scrape_jobs")
              .select("options_purged_at")
              .eq("institution_id", institutionId)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            return job.data?.options_purged_at;
          },
          { timeout: 120_000 },
        )
        .not.toBeNull();
    });
  });

  test("mixed Crawl reviews successes and records retryable failures", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await openScrapeJobs(page, base);
      await page.getByRole("tab", { name: "Crawl" }).click();
      await page.getByLabel("Public URL").fill(lifecycleFixtureUrls.mixedCrawl);
      await page.getByRole("button", { name: "Start job" }).click();

      await expectJobState(page, "needs_review");
      await expect
        .poll(
          async () => {
            const failed = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("canonical_url, retryable")
              .eq("institution_id", institutionId)
              .eq("result_kind", "content")
              .eq("state", "failed");
            const rows = failed.data ?? [];
            return (
              rows.length >= 1 &&
              rows.every((r) => r.retryable) &&
              rows.some((r) => r.canonical_url.includes("mixed-bad"))
            );
          },
          { timeout: 120_000 },
        )
        .toBe(true);

      await approveVisibleResults(page);
      await expectJobState(page, "failed");
      await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
      await assertNoCanariesInBrowserStorage(page);

      await expect
        .poll(
          async () => {
            const links = await fixture.admin
              .from("knowledge_sources")
              .select("id")
              .eq("institution_id", institutionId)
              .eq("kind", "web");
            return links.data?.length ?? 0;
          },
          { timeout: 120_000 },
        )
        .toBeGreaterThanOrEqual(1);
    });
  });

  test("Map discoveries purge and selections create one Scrape Job each with no direct Knowledge Item", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await openScrapeJobs(page, base);
      await page.getByRole("tab", { name: "Map" }).click();
      await page.getByLabel("Public URL").fill(lifecycleFixtureUrls.mapSource);
      await page.getByRole("button", { name: "Start job" }).click();
      await expect
        .poll(
          async () => {
            const discoveries = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("id")
              .eq("institution_id", institutionId)
              .eq("result_kind", "discovery");
            return discoveries.data?.length ?? 0;
          },
          { timeout: 120_000 },
        )
        .toBeGreaterThanOrEqual(1);
      await assertNoCanariesInBrowserStorage(page);

      const discoveryChecks = page.getByRole("checkbox", { name: /select discovery/i });
      await expect(discoveryChecks.first()).toBeVisible();
      const discoveryCount = await discoveryChecks.count();
      expect(discoveryCount).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < discoveryCount; i++) {
        await discoveryChecks.nth(i).check();
      }
      await page.getByRole("button", { name: "Scrape selected" }).click();

      await expect(page.getByLabel("Created jobs")).toBeVisible();
      const createdLinks = page.getByLabel("Created jobs").getByRole("link");
      await expect(createdLinks).toHaveCount(discoveryCount);
      await expect
        .poll(
          async () => {
            const created = await fixture.admin
              .from("web_scrape_jobs")
              .select("id, operation")
              .eq("institution_id", institutionId)
              .eq("operation", "scrape")
              .neq("source_url", lifecycleFixtureUrls.mapSource);
            return created.data?.length ?? 0;
          },
          { timeout: 120_000 },
        )
        .toBeGreaterThanOrEqual(discoveryCount);
      const webSources = await fixture.admin
        .from("knowledge_sources")
        .select("id")
        .eq("institution_id", institutionId)
        .eq("kind", "web");
      expect(webSources.data?.length ?? 0).toBe(0);
    });
  });

  test("cross-tenant job/result/artifact/item access is denied", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await openScrapeJobs(page, base);
      await submitScrape(page, lifecycleFixtureUrls.allFormats);
      await expectJobState(page, "needs_review");
      const job = await fixture.admin
        .from("web_scrape_jobs")
        .select("id")
        .eq("institution_id", institutionId)
        .limit(1)
        .single();
      expect(job.error).toBeNull();
      const slug = base.split("/").pop()!;

      // A user with no membership in tenant A cannot read or render the job.
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantB);
      await page.goto(`${base}/knowledge/web-scraping/jobs/${job.data!.id}`);
      await expect(page.getByText("Approve")).toHaveCount(0);
      const apiRes = await page.evaluate(async (jobId) => {
        const res = await fetch(`/api/workspaces/${slug}/scrape-jobs/${jobId}`, {
          headers: { Accept: "application/json" },
        });
        return { status: res.status };
      }, job.data!.id);
      expect(apiRes.status).toBe(403);
    });
  });

  test("desktop and mobile surfaces expose no legacy or cross-domain controls", async ({
    page,
  }, _testInfo) => {
    await withPlatformFixture(async (fixture) => {
      const { base } = await createInstitutionAndMembership(page, fixture);
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);

      await openScrapeJobs(page, base);
      for (const text of ["Configurations", "Schedule", "API settings", "Extract", "Search"]) {
        await expect(page.getByText(text, { exact: true })).toHaveCount(0);
      }
      await expect(page.getByText("firecrawl.dev", { exact: false })).toHaveCount(0);

      const jobDetail = `${base}/knowledge/web-scraping/jobs/00000000-0000-4000-8000-000000000000`;
      await page.goto(jobDetail);
      await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Unpublish" })).toHaveCount(0);
    });
  });
});
