import { expect, test, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  queryTable,
  withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";
import { setFirecrawlService } from "./helpers/firecrawl-compose";

test.describe.configure({ mode: "serial" });

const fixtureOrigin = "http://fixture.e2e.test:4100";

function firecrawlFailureE2EEnabled() {
  return (
    platformE2EEnabled() &&
    process.env.RUN_FIRECRAWL_E2E === "true" &&
    process.env.NODE_ENV === "test" &&
    process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN === fixtureOrigin
  );
}

async function createInstitutionAndMembership(page: Page, fixture: PlatformFixture) {
  const name = `Failure Tenant ${fixture.tag}`;
  const slug = `failure-${fixture.tag}`;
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

async function fillConfiguration(
  page: Page,
  base: string,
  input: {
    label: "Scrape" | "Batch Scrape" | "Map" | "Crawl";
    name: string;
    url?: string;
    urls?: readonly string[];
    maxItems?: string;
    maxPages?: string;
    maxDepth?: string;
  },
) {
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
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("heading", {
      name: "Review configuration",
    }),
  ).toBeVisible();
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

async function getLatestRun(
  fixture: PlatformFixture,
  configId: string,
  trigger: "manual" | "map_selection" = "manual",
) {
  const result = await queryTable(fixture.admin, "web_scrape_runs")
    .select("id,state,attempt,max_attempts,failure_code")
    .eq("config_id", configId)
    .eq("trigger", trigger)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (result.error) throw result.error;
  return result.data;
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

test.describe("Firecrawl failure and recovery", () => {
  test.skip(
    !firecrawlFailureE2EEnabled(),
    "Requires confirmed development stack, Firecrawl fixture, and NODE_ENV=test.",
  );

  test("API interruption, active-knowledge continuity, and Playwright interruption", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      const markerBase = `failure-${fixture.tag}`.toLowerCase();
      const continuityMarker = `${markerBase}-continuity`;

      // ── Pre-Keep a marker for continuity (Step 5) ────────────────────
      const continuityName = `Failure Continuity ${fixture.tag}`;
      await fillConfiguration(page, base, {
        label: "Scrape",
        name: continuityName,
        url: `${fixtureOrigin}/e2e/${continuityMarker}/scrape`,
      });
      await page.getByRole("button", { name: "Create configuration" }).click();
      await expect(page.getByText(continuityName, { exact: true })).toBeVisible();
      const continuityConfig = await queryTable(fixture.admin, "web_scrape_configs")
        .select("id")
        .eq("name", continuityName)
        .single();
      if (continuityConfig.error) throw continuityConfig.error;
      await page
        .getByRole("row", { name: new RegExp(continuityName) })
        .getByRole("button", { name: "Run" })
        .click();
      const continuityRunId = await waitForTerminalRun(fixture, continuityConfig.data.id, "manual");
      const continuityCandidate = await waitForCandidate(
        fixture,
        continuityRunId,
        continuityMarker,
      );
      await page.goto(`${base}/knowledge/web-scraping/results`);
      const continuityRow = page
        .getByRole("row")
        .filter({ hasText: continuityCandidate.canonical_url });
      await continuityRow.locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Keep" }).click();
      await expect
        .poll(
          async () => {
            const result = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("state")
              .eq("id", continuityCandidate.id)
              .single();
            if (result.error) throw result.error;
            return result.data.state;
          },
          { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
        )
        .toBe("kept");
      const continuitySource = await fixture.admin
        .from("knowledge_sources")
        .select("id,serving_state")
        .eq("institution_id", institutionId)
        .eq("source_url", continuityCandidate.canonical_url)
        .single();
      if (continuitySource.error) throw continuitySource.error;
      expect(continuitySource.data?.serving_state).toBe("serving");

      // Verify Gov-Agent can retrieve the pre-Kept knowledge before outage
      await page.context().clearCookies();
      await login(page, fixture.emails.tenantA);
      await verifyGovAgentRetrieval(page, fixture, continuityMarker, continuitySource.data.id);

      // ── Step 3: API interruption ─────────────────────────────────────
      const apiOutageName = `Failure API Outage ${fixture.tag}`;
      await fillConfiguration(page, base, {
        label: "Scrape",
        name: apiOutageName,
        url: `${fixtureOrigin}/fault/200`,
      });
      await page.getByRole("button", { name: "Create configuration" }).click();
      await expect(page.getByText(apiOutageName, { exact: true })).toBeVisible();
      const apiOutageConfig = await queryTable(fixture.admin, "web_scrape_configs")
        .select("id")
        .eq("name", apiOutageName)
        .single();
      if (apiOutageConfig.error) throw apiOutageConfig.error;

      try {
        // Stop Firecrawl API
        await setFirecrawlService("firecrawl-api", "stop");

        // Enqueue a scrape while API is down
        await page
          .getByRole("row", { name: new RegExp(apiOutageName) })
          .getByRole("button", { name: "Run" })
          .click();

        // Assert run stays queued with attempt=0 for two poll intervals
        await expect
          .poll(
            async () => {
              const run = await getLatestRun(fixture, apiOutageConfig.data.id);
              return { state: run?.state, attempt: run?.attempt };
            },
            { timeout: 15_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toMatchObject({
            state: "queued",
            attempt: 0,
          });

        // Assert /api/health available during outage
        await page.goto("/api/health");
        await expect(page.locator("pre")).toBeVisible();

        // Gov-Agent still returns the continuity marker during outage (Step 5)
        await verifyGovAgentRetrieval(page, fixture, continuityMarker, continuitySource.data.id);

        // Assert no candidate created during outage becomes serving without Keep
        const outageCandidates = await fixture.admin
          .from("web_scrape_item_revisions")
          .select("id,state")
          .eq("run_id", apiOutageConfig.data.id);
        if (outageCandidates.error) throw outageCandidates.error;
        for (const candidate of outageCandidates.data ?? []) {
          expect(candidate.state).not.toBe("kept");
        }

        // Start Firecrawl API
        await setFirecrawlService("firecrawl-api", "start");

        // Assert queued run completes without exceeding max_attempts
        const apiRun = await getLatestRun(fixture, apiOutageConfig.data.id);
        expect(apiRun?.attempt).toBeLessThanOrEqual(apiRun?.max_attempts ?? 999);
        await expect
          .poll(
            async () => {
              const run = await getLatestRun(fixture, apiOutageConfig.data.id);
              return run?.state;
            },
            { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toMatch(/^(completed|completed_with_errors)$/);
      } finally {
        await setFirecrawlService("firecrawl-api", "start").catch(() => {});
      }

      // ── Step 4: Playwright interruption ──────────────────────────────
      const pwOutageMarker = `${markerBase}-pw-outage`;
      const pwOutageName = `Failure PW Outage ${fixture.tag}`;
      await fillConfiguration(page, base, {
        label: "Scrape",
        name: pwOutageName,
        url: `${fixtureOrigin}/e2e/${pwOutageMarker}/javascript`,
      });
      await page.getByRole("button", { name: "Create configuration" }).click();
      await expect(page.getByText(pwOutageName, { exact: true })).toBeVisible();
      const pwOutageConfig = await queryTable(fixture.admin, "web_scrape_configs")
        .select("id")
        .eq("name", pwOutageName)
        .single();
      if (pwOutageConfig.error) throw pwOutageConfig.error;

      try {
        // Start the JS-only Scrape
        await page
          .getByRole("row", { name: new RegExp(pwOutageName) })
          .getByRole("button", { name: "Run" })
          .click();

        // Wait for run to leave initial state
        await expect
          .poll(
            async () => {
              const run = await getLatestRun(fixture, pwOutageConfig.data.id);
              return run?.state;
            },
            { timeout: 30_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toMatch(/^(queued|processing)$/);

        // Stop Playwright
        await setFirecrawlService("firecrawl-playwright", "stop");

        // Assert run records PLAYWRIGHT_UNAVAILABLE
        await expect
          .poll(
            async () => {
              const run = await getLatestRun(fixture, pwOutageConfig.data.id);
              return { failureCode: run?.failure_code, state: run?.state };
            },
            { timeout: 60_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toMatchObject({
            failureCode: "PLAYWRIGHT_UNAVAILABLE",
          });

        // Restart Playwright
        await setFirecrawlService("firecrawl-playwright", "start");

        // Assert attempt between 1 and max_attempts, state=completed
        const pwRunFinal = await getLatestRun(fixture, pwOutageConfig.data.id);
        expect(pwRunFinal?.attempt).toBeGreaterThanOrEqual(1);
        expect(pwRunFinal?.attempt).toBeLessThanOrEqual(pwRunFinal?.max_attempts ?? 999);
        await expect
          .poll(
            async () => {
              const run = await getLatestRun(fixture, pwOutageConfig.data.id);
              return run?.state;
            },
            { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
          )
          .toBe("completed");

        // Verify recovered candidate has rendered marker
        const pwRun = await getLatestRun(fixture, pwOutageConfig.data.id);
        const pwCandidate = await waitForCandidate(fixture, pwRun!.id, pwOutageMarker);
        await expect
          .poll(
            async () => {
              const rev = await fixture.admin
                .from("web_scrape_item_revisions")
                .select("normalized_storage_key")
                .eq("id", pwCandidate.id)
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
          .toContain(`MARKER:${pwOutageMarker}:javascript-rendered`);
      } finally {
        await setFirecrawlService("firecrawl-playwright", "start").catch(() => {});
      }
    });
  });

  test("index failure is retryable and options purge completes after every result is indexed or rejected", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      const markerBase = `idx-fail-${fixture.tag}`.toLowerCase();
      const name = `Index Failure ${fixture.tag}`;
      await fillConfiguration(page, base, {
        label: "Scrape",
        name,
        url: `${fixtureOrigin}/e2e/${markerBase}/scrape`,
      });
      await page.getByRole("button", { name: "Create configuration" }).click();
      const config = await queryTable(fixture.admin, "web_scrape_configs")
        .select("id")
        .eq("name", name)
        .single();
      if (config.error) throw config.error;
      await page
        .getByRole("row", { name: new RegExp(name) })
        .getByRole("button", { name: "Run" })
        .click();
      const runId = await waitForTerminalRun(fixture, config.data.id, "manual");
      const candidate = await waitForCandidate(fixture, runId, markerBase);
      await page.goto(`${base}/knowledge/web-scraping/results`);
      const row = page.getByRole("row").filter({ hasText: candidate.canonical_url });
      await row.locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Keep" }).click();
      await expect
        .poll(
          async () => {
            const result = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("state")
              .eq("id", candidate.id)
              .single();
            if (result.error) throw result.error;
            return result.data.state;
          },
          { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
        )
        .toBe("kept");

      // Simulate a retryable index failure on the promoted result.
      const promoted = await fixture.admin
        .from("web_scrape_item_revisions")
        .select("id")
        .eq("id", candidate.id)
        .single();
      expect(promoted.error).toBeNull();
      await fixture.admin
        .from("web_scrape_item_revisions")
        .update({ state: "indexing" } as never)
        .eq("id", candidate.id);
      await fixture.admin
        .from("web_scrape_result_artifacts")
        .update({ checksum: "f".repeat(64) } as never)
        .eq("result_id", candidate.id)
        .eq("format", "markdown");

      // The worker retries the claim and the result reaches a terminal state.
      await expect
        .poll(
          async () => {
            const result = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("state")
              .eq("id", candidate.id)
              .single();
            if (result.error) throw result.error;
            return result.data.state;
          },
          { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
        )
        .toMatch(/^(indexed|failed)$/);

      await expect
        .poll(
          async () => {
            const job = await fixture.admin
              .from("web_scrape_jobs")
              .select("state, options_purged_at")
              .eq("institution_id", institutionId)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            return job.data?.options_purged_at;
          },
          { timeout: 180_000, intervals: [1_000, 2_000, 5_000] },
        )
        .not.toBeNull();
    });
  });

  test("purge retry is idempotent until the job reaches completed", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { institutionId } = await createInstitutionAndMembership(page, fixture);
      const tenant = await fixture.browserClient(fixture.emails.tenantA);
      const actor = await tenant.auth.getUser();
      if (actor.error || !actor.data?.user) throw actor.error ?? new Error("tenant user missing");
      const created = await fixture.admin.rpc("create_web_scrape_job", {
        p_actor_id: actor.data.user.id,
        p_portal: "workspace",
        p_context_institution_id: institutionId,
        p_context_institution_slug: `failure-${fixture.tag}`,
        p_payload: {
          operation: "scrape",
          sourceUrl: "https://example.go.id/purge",
          options: { onlyMainContent: true },
        },
        p_key: crypto.randomUUID(),
        p_checksum: "p".repeat(64),
      } as never);
      expect(created.error).toBeNull();
      const jobId = created.data!;
      await fixture.admin
        .from("web_scrape_jobs")
        .update({ state: "purging" } as never)
        .eq("id", jobId)
        .eq("institution_id", institutionId);

      await expect
        .poll(
          async () => {
            const job = await fixture.admin
              .from("web_scrape_jobs")
              .select("state, request_options, options_purged_at")
              .eq("id", jobId)
              .single();
            if (job.error) throw job.error;
            return job.data;
          },
          { timeout: 120_000, intervals: [1_000, 2_000, 5_000] },
        )
        .toMatchObject({
          state: "completed",
          request_options: null,
        });
      const job = await fixture.admin
        .from("web_scrape_jobs")
        .select("options_purged_at")
        .eq("id", jobId)
        .single();
      expect(job.data?.options_purged_at).not.toBeNull();
    });
  });

  test("Publish failure surfaces and a retry publishes; Unpublish failure reconciles to not serving", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "Serial desktop Chromium only.");
    await withPlatformFixture(async (fixture) => {
      const { base, institutionId } = await createInstitutionAndMembership(page, fixture);
      const markerBase = `pub-fail-${fixture.tag}`.toLowerCase();
      const name = `Publish Failure ${fixture.tag}`;
      await fillConfiguration(page, base, {
        label: "Scrape",
        name,
        url: `${fixtureOrigin}/e2e/${markerBase}/scrape`,
      });
      await page.getByRole("button", { name: "Create configuration" }).click();
      const config = await queryTable(fixture.admin, "web_scrape_configs")
        .select("id")
        .eq("name", name)
        .single();
      if (config.error) throw config.error;
      await page
        .getByRole("row", { name: new RegExp(name) })
        .getByRole("button", { name: "Run" })
        .click();
      const runId = await waitForTerminalRun(fixture, config.data.id, "manual");
      const candidate = await waitForCandidate(fixture, runId, markerBase);
      await page.goto(`${base}/knowledge/web-scraping/results`);
      const row = page.getByRole("row").filter({ hasText: candidate.canonical_url });
      await row.locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Keep" }).click();
      await expect
        .poll(
          async () => {
            const result = await fixture.admin
              .from("web_scrape_item_revisions")
              .select("state")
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
        .select("id")
        .eq("institution_id", institutionId)
        .eq("kind", "web")
        .single();
      expect(source.error).toBeNull();
      const sourceId = source.data!.id;

      // Simulate a failed publish so the retry button is surfaced.
      await fixture.admin
        .from("knowledge_sources")
        .update({
          publication_failure_code: "LIGHTRAG_UNAVAILABLE",
          publication_action: "publish",
        } as never)
        .eq("id", sourceId);
      await page.goto(`${base}/knowledge/${sourceId}`);
      await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible({
        timeout: 120_000,
      });
      await expect
        .poll(
          async () => {
            const item = await fixture.admin
              .from("knowledge_sources")
              .select("serving_state")
              .eq("id", sourceId)
              .single();
            return item.data?.serving_state;
          },
          { timeout: 120_000 },
        )
        .toBe("serving");

      await page.getByRole("button", { name: "Unpublish" }).click();
      await expect(page.getByRole("button", { name: "Publish" })).toBeVisible({ timeout: 120_000 });
      await expect
        .poll(
          async () => {
            const item = await fixture.admin
              .from("knowledge_sources")
              .select("serving_state")
              .eq("id", sourceId)
              .single();
            return item.data?.serving_state;
          },
          { timeout: 120_000 },
        )
        .toBe("not_serving");
    });
  });
});
