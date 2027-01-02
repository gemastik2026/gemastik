import { expect, test, type Response } from "playwright/test";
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
import { knowledgeToken, syntheticPdf } from "../fixtures.ts";
import { sanitizeReportText } from "../report.ts";

async function fetchMockEventTypes(url: string): Promise<Record<string, number>> {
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

test("Knowledge dan AI: PDF sintetis diekstrak, diindeks, ditemukan lewat chat dengan sumber", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const cfg = config();
  const token = knowledgeToken(cfg.runId);
  const title = `Kebijakan Sintetis ${cfg.runId}`;
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "id-ID",
  });
  const adminPage = await adminContext.newPage();
  try {
    await loginPlatform(adminPage);
    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await adminPage
      .getByRole("heading", { name: "Knowledge", exact: true })
      .waitFor({ timeout: 60_000 });
    await adminPage.getByRole("button", { name: "Tambah sumber", exact: true }).click();
    const dialog = adminPage.getByRole("dialog").last();
    await dialog.waitFor({ timeout: 30_000 });
    await dialog.locator("#knowledge-title").fill(title);
    await dialog.locator("#knowledge-file").setInputFiles({
      name: `kebijakan-${cfg.runId}.pdf`,
      mimeType: "application/pdf",
      buffer: syntheticPdf(
        `Kebijakan Sintetis ${token}. Ringkasan resmi sintetis untuk pengujian.`,
      ),
    });
    const summary = dialog.getByText(/^\d+ file berhasil diunggah\./);
    const alert = dialog.getByRole("alert");
    const actionStatuses: number[] = [];
    const recordAction = (response: Response) => {
      const request = response.request();
      if (
        new URL(response.url()).pathname === "/platform/knowledge" &&
        request.method() === "POST" &&
        request.headers()["next-action"]
      ) {
        actionStatuses.push(response.status());
      }
    };
    adminPage.on("response", recordAction);
    try {
      await dialog.getByRole("button", { name: "Tambahkan sumber", exact: true }).click();
      await summary.or(alert).first().waitFor({ timeout: 60_000 });
      await expect(summary).toContainText("1 file berhasil diunggah.", { timeout: 1_000 });
    } catch (error) {
      const diagnostic = {
        actionStatuses,
        summary: await summary.allTextContents(),
        alerts: await alert.allTextContents(),
        fileErrors: await dialog.locator("p.text-destructive").allTextContents(),
      };
      const detail = sanitizeReportText(error instanceof Error ? error.message : String(error), {
        maxLength: 500,
      });
      const diagnosticText = sanitizeReportText(JSON.stringify(diagnostic), { maxLength: 1000 });
      throw new Error(`${detail}\nDiagnostik unggah: ${diagnosticText}`);
    } finally {
      adminPage.off("response", recordAction);
    }

    const collectionResponse = await platformRequest(
      adminContext,
      `/platform/knowledge/collection?owner=platform&mode=numbered&page=1&pageSize=50&search=${encodeURIComponent(title)}`,
    );
    expect(collectionResponse.ok(), "koleksi knowledge tidak dapat dibaca").toBeTruthy();
    const collectionRaw = await responseJson(collectionResponse);
    const items: unknown[] =
      isRecord(collectionRaw) && isUnknownArray(collectionRaw["items"])
        ? collectionRaw["items"]
        : [];
    const sourceItem = items.find(
      (item) => isRecord(item) && typeof item["title"] === "string" && item["title"] === title,
    );
    if (!isRecord(sourceItem) || typeof sourceItem["id"] !== "string") {
      throw new Error("Sumber knowledge sintetis tidak ditemukan setelah unggah");
    }
    const sourceId = sourceItem["id"];
    updateState((state) => {
      state.ppidSourceId = sourceId;
      state.knowledgeToken = token;
    });

    await waitFor(
      "parse PDF sintetis selesai",
      async () => {
        const response = await platformRequest(
          adminContext,
          `/platform/knowledge/${sourceId}/parse`,
        );
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        if (!isRecord(raw)) return false;
        return (
          raw["reviewStatus"] === "awaiting_review" &&
          typeof raw["markdown"] === "string" &&
          raw["markdown"].includes(token)
        );
      },
      90_000,
      500,
    );

    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge/${sourceId}/review`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    const editor = adminPage.getByLabel("Markdown hasil parsing", { exact: true });
    await editor.waitFor({ timeout: 60_000 });
    expect(await editor.inputValue()).toContain(token);
    await adminPage.getByRole("button", { name: /Setujui versi/ }).click();

    await waitFor(
      "sumber knowledge terindeks",
      async () => {
        const response = await platformRequest(adminContext, `/platform/knowledge/${sourceId}`);
        if (!response.ok()) return false;
        const raw = await responseJson(response);
        return (
          isRecord(raw) &&
          typeof raw["indexedRevisionId"] === "string" &&
          raw["indexedRevisionId"].length > 0
        );
      },
      120_000,
      500,
    );

    await adminPage.goto(`${cfg.platformWebUrl}/platform/knowledge/${sourceId}`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    const publishButton = adminPage.getByRole("button", { name: "Publish", exact: true });
    await publishButton.waitFor({ timeout: 60_000 });
    await publishButton.click();
    await waitFor(
      "sumber knowledge terbit",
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
    await composer.fill(`Apa isi kebijakan sintetis dengan penanda ${token}?`);
    await citizenPage.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    const answer = citizenPage
      .locator('[data-testid="gov-agent-message"]')
      .filter({ hasText: token })
      .last();
    await answer.waitFor({ timeout: 180_000 });
    await answer.locator('[data-testid="message-citations"]').waitFor({ timeout: 30_000 });
    const answerText = (await answer.innerText()).replace(/\s+/g, " ");
    expect(answerText).toContain(token);
    expect(answerText).toContain(title);
    expect(answerText).toMatch(/\[\d+\]/);
  } finally {
    await citizenContext.close();
  }

  if (cfg.mockAiUrl) {
    const events = await fetchMockEventTypes(cfg.mockAiUrl);
    expect(events["ollama_chat"] ?? 0).toBeGreaterThan(0);
    expect(events["parse_job_create"] ?? 0).toBeGreaterThan(0);
    expect(events["parse_job_artifact"] ?? 0).toBeGreaterThan(0);
    expect(events["lightrag_upload"] ?? 0).toBeGreaterThan(0);
    expect(events["lightrag_query_stream"] ?? 0).toBeGreaterThan(0);
    expect(events["lightrag_retrieve"] ?? 0).toBeGreaterThan(0);
    expect(events["lightrag_rerank"] ?? 0).toBeGreaterThan(0);
    expect(events["lightrag_synthesize"] ?? 0).toBeGreaterThan(0);
  }
});
