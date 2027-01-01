import { expect, test } from "playwright/test";
import {
  config,
  isRecord,
  isUnknownArray,
  loginPlatform,
  openGovAgent,
  platformRequest,
  responseJson,
  updateState,
  waitFor,
} from "../helpers/harness.ts";
import { controlledPageToken } from "../fixtures.ts";

async function mockEvents(url: string): Promise<Record<string, number>> {
  if (!url) return {};
  const response = await fetch(`${url}/__events`, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) return {};
  const raw: unknown = await response.json();
  if (!isRecord(raw) || !isUnknownArray(raw["events"])) return {};
  return raw["events"].reduce<Record<string, number>>((accumulator, event) => {
    if (!isRecord(event) || typeof event["type"] !== "string") return accumulator;
    accumulator[event["type"]] = (accumulator[event["type"]] ?? 0) + 1;
    return accumulator;
  }, {});
}

test("Firecrawl: halaman terkendali diambil dan hasilnya masuk alur pengetahuan", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const cfg = config();
  const token = controlledPageToken(cfg.runId);
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "id-ID",
  });
  const adminPage = await adminContext.newPage();
  let sourceId = "";
  try {
    await loginPlatform(adminPage);
    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge/web-scraping`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await adminPage
      .getByRole("heading", { name: "Scrape Jobs", exact: true })
      .waitFor({ timeout: 60_000 });
    await adminPage.locator("#scrape-source-url").fill(cfg.controlledPageUrl);
    const createdPromise = adminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/platform/scrape-jobs",
      { timeout: 60_000 },
    );
    await adminPage.getByRole("button", { name: "Start job", exact: true }).click();
    const createdResponse = await createdPromise;
    expect(createdResponse.status()).toBe(201);
    const createdRaw: unknown = await createdResponse.json();
    if (!isRecord(createdRaw) || typeof createdRaw["id"] !== "string") {
      throw new Error("Respons pembuatan scrape job tidak memuat id");
    }
    const jobId = createdRaw["id"];

    let resultId = "";
    await waitFor(
      "hasil scrape menunggu tinjauan",
      async () => {
        const response = await platformRequest(adminContext, `/platform/scrape-jobs/${jobId}`);
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        if (!isRecord(raw) || !isRecord(raw["results"])) return false;
        const itemsValue: unknown = raw["results"]["items"];
        if (!isUnknownArray(itemsValue)) return false;
        const items: unknown[] = itemsValue;
        const pending = items.find(
          (item) =>
            isRecord(item) && item["state"] === "needs_review" && typeof item["id"] === "string",
        );
        if (!isRecord(pending) || typeof pending["id"] !== "string") return false;
        resultId = pending["id"];
        return true;
      },
      120_000,
      500,
    );

    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge/web-scraping/jobs/${jobId}`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await adminPage
      .getByRole("button", { name: /^Preview / })
      .first()
      .click();
    await adminPage.getByText(token, { exact: false }).first().waitFor({ timeout: 30_000 });
    const checkbox = adminPage.getByRole("checkbox", { name: /^Select result / }).first();
    await checkbox.click();
    const reviewPromise = adminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith(`/scrape-jobs/${jobId}/review`),
      { timeout: 60_000 },
    );
    await adminPage.getByRole("button", { name: "Approve", exact: true }).click();
    const reviewResponse = await reviewPromise;
    expect(reviewResponse.ok(), "persetujuan hasil scrape gagal").toBeTruthy();

    await waitFor(
      "hasil scrape terindeks ke knowledge",
      async () => {
        const response = await platformRequest(adminContext, `/platform/scrape-jobs/${jobId}`);
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        if (!isRecord(raw)) return false;
        const links: unknown[] = isUnknownArray(raw["knowledgeLinks"]) ? raw["knowledgeLinks"] : [];
        const link = links.find((item) => isRecord(item) && typeof item["sourceId"] === "string");
        if (!isRecord(link) || typeof link["sourceId"] !== "string") return false;
        sourceId = link["sourceId"];
        updateState((state) => {
          state.firecrawlSourceId = sourceId;
          state.controlledPageToken = token;
        });
        return true;
      },
      120_000,
      500,
    );

    const scrapeSource = { published: false };
    await waitFor(
      "knowledge dari scrape siap terbit",
      async () => {
        const response = await platformRequest(adminContext, `/platform/knowledge/${sourceId}`);
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        if (!isRecord(raw)) return false;
        if (typeof raw["activeRevisionId"] === "string" && raw["activeRevisionId"].length > 0) {
          scrapeSource.published = true;
          return true;
        }
        return raw["availableAction"] === "publish" && raw["pendingAction"] === null;
      },
      120_000,
      500,
    );

    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge/${sourceId}`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    if (!scrapeSource.published) {
      await adminPage.getByRole("button", { name: "Publish", exact: true }).click();
    }
    await waitFor(
      "knowledge dari scrape terbit",
      async () => {
        const response = await platformRequest(adminContext, `/platform/knowledge/${sourceId}`);
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        return (
          isRecord(raw) &&
          typeof raw["activeRevisionId"] === "string" &&
          raw["activeRevisionId"].length > 0
        );
      },
      120_000,
      500,
    );
    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage.getByText("Published", { exact: true }).first().waitFor({ timeout: 30_000 });
    expect(resultId).not.toBe("");
  } finally {
    await adminContext.close();
  }

  const citizenContext = await browser.newContext({
    viewport: { width: 1360, height: 960 },
    locale: "id-ID",
  });
  const citizenPage = await citizenContext.newPage();
  try {
    await citizenPage.goto(cfg.platformWebUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await openGovAgent(citizenPage);
    const composer = citizenPage.getByLabel("Ketik pertanyaan Anda");
    await composer.waitFor({ timeout: 30_000 });
    await composer.fill(`Apa isi berita kendali sintetis dengan penanda ${token}?`);
    await citizenPage.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    const answer = citizenPage
      .locator('[data-testid="gov-agent-message"]')
      .filter({ hasText: token })
      .last();
    await answer.waitFor({ timeout: 180_000 });
    await answer.locator('[data-testid="message-citations"]').waitFor({ timeout: 30_000 });
    expect((await answer.innerText()).replace(/\s+/g, " ")).toContain(token);
  } finally {
    await citizenContext.close();
  }

  if (cfg.mockAiUrl) {
    const events = await mockEvents(cfg.mockAiUrl);
    expect(events["firecrawl_scrape"] ?? 0).toBeGreaterThan(0);
    expect(events["controlled_page"] ?? 0).toBeGreaterThan(0);
  }
});
