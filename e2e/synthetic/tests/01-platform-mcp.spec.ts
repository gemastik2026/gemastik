import { expect, test } from "playwright/test";
import {
  config,
  isRecord,
  isUnknownArray,
  loginPlatform,
  platformRequest,
  readState,
  responseJson,
  updateState,
  waitFor,
} from "../helpers/harness.ts";

test("platform: admin masuk, menghubungkan tiga MCP, discovery, dan publikasi revisi", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const cfg = config();
  await loginPlatform(page);

  const institutionNames: Record<string, string> = {
    ppid: "PPID",
    dukcapil: "Dukcapil",
    dpmptsp: "DPMPTSP",
  };
  const existingResponse = await platformRequest(context, "/platform/institutions");
  expect(existingResponse.ok()).toBeTruthy();
  const existingRaw = await responseJson(existingResponse);
  const existingList = isUnknownArray(existingRaw)
    ? existingRaw
    : isRecord(existingRaw) && isUnknownArray(existingRaw["institutions"])
      ? existingRaw["institutions"]
      : [];
  const institutions: Record<string, { id: string; slug: string; name: string }> = {};
  for (const entry of existingList) {
    if (!isRecord(entry)) continue;
    const slug = typeof entry["slug"] === "string" ? entry["slug"] : "";
    const id = typeof entry["id"] === "string" ? entry["id"] : "";
    const name = typeof entry["name"] === "string" ? entry["name"] : "";
    if (slug && id && name) institutions[slug] = { id, slug, name };
  }
  for (const slug of ["dukcapil", "dpmptsp"]) {
    if (institutions[slug]) continue;
    const created = await platformRequest(context, "/platform/institutions", {
      method: "POST",
      data: { name: institutionNames[slug], slug },
    });
    expect(
      created.ok(),
      `gagal membuat instansi ${slug}: ${String(created.status())}`,
    ).toBeTruthy();
    const raw = await responseJson(created);
    const record = isRecord(raw) && isRecord(raw["institution"]) ? raw["institution"] : raw;
    if (!isRecord(record) || typeof record["id"] !== "string") {
      throw new Error(`Respons pembuatan instansi ${slug} tidak memuat id`);
    }
    institutions[slug] = { id: record["id"], slug, name: institutionNames[slug] ?? slug };
  }
  const ppidInstitution = institutions["ppid"];
  const dukcapilInstitution = institutions["dukcapil"];
  const dpmptspInstitution = institutions["dpmptsp"];
  if (!ppidInstitution || !dukcapilInstitution || !dpmptspInstitution) {
    throw new Error("Instansi PPID, Dukcapil, dan DPMPTSP wajib tersedia");
  }

  const connections = [
    {
      key: "ppid",
      name: "PPID Sintetis",
      endpoint: "http://ppid-mcp-server:8001/mcp",
      token: cfg.ppidMcpToken,
      institution: ppidInstitution,
      tool: "ppid.lookup_status",
    },
    {
      key: "dukcapil",
      name: "Dukcapil Sintetis",
      endpoint: "http://dukcapil-mcp-server:8101/mcp",
      token: cfg.dukcapilMcpToken,
      institution: dukcapilInstitution,
      tool: "dukcapil.list_services",
    },
    {
      key: "dpmptsp",
      name: "DPMPTSP Sintetis",
      endpoint: "http://dpmptsp-mcp-server:8201/mcp",
      token: cfg.dpmptspMcpToken,
      institution: dpmptspInstitution,
      tool: "dpmptsp.list_services",
    },
  ];

  const connectionIds: Record<string, string> = {};
  for (const item of connections) {
    await page.goto(`${cfg.platformWebUrl}/platform/mcp`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await page
      .getByRole("heading", { name: "Integrasi MCP", exact: true })
      .waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Tambah koneksi", exact: true }).click();
    const dialog = page.getByRole("dialog").last();
    await dialog.waitFor({ timeout: 30_000 });
    await dialog.getByLabel("Pemilik resource").selectOption(item.institution.id);
    await dialog.locator("#mcp-name").fill(item.name);
    await dialog.locator("#mcp-endpoint").fill(item.endpoint);
    const auth = dialog.locator("#mcp-auth");
    if ((await auth.evaluate((element) => element.tagName)) === "SELECT") {
      await auth.selectOption("bearer_token");
    } else {
      await auth.click();
      await page.getByRole("option", { name: "bearer_token", exact: true }).click();
    }
    await dialog.locator("#mcp-bearer").fill(item.token);
    await dialog.getByRole("button", { name: "Simpan koneksi", exact: true }).click();
    await page
      .getByText("Koneksi MCP berhasil disimpan.", { exact: false })
      .first()
      .waitFor({ timeout: 30_000 });
    if (await dialog.isVisible().catch(() => false)) {
      const closeButton = dialog.getByRole("button", { name: "Close", exact: true });
      if ((await closeButton.count()) > 0) {
        await closeButton.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
    }
    const row = page.getByRole("row").filter({ hasText: item.name }).first();
    await row.waitFor({ timeout: 30_000 });
    await row.getByRole("link", { name: "Kelola", exact: true }).click();
    await page.waitForURL(/\/platform\/mcp\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const connectionId = page.url().split("/").at(-1) ?? "";
    expect(connectionId).not.toBe("");
    connectionIds[item.key] = connectionId;
    await page.getByRole("heading", { name: item.name, exact: true }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Jalankan discovery", exact: true }).click();
    await page.getByText(item.tool, { exact: true }).waitFor({ timeout: 60_000 });
    const publishButton = page.getByRole("button", { name: /^Publikasikan revisi \d+$/ }).first();
    await publishButton.waitFor({ timeout: 30_000 });
    const publishLabel = (await publishButton.innerText()).trim();
    const revision = /(\d+)/.exec(publishLabel)?.[1] ?? "1";
    await publishButton.click();
    await page
      .getByText(`Terbit pada revisi ${revision}`, { exact: false })
      .first()
      .waitFor({ timeout: 60_000 });
    await page.getByText(item.tool, { exact: true }).waitFor({ timeout: 30_000 });
    await waitFor(
      `koneksi ${item.name} tersimpan`,
      () => connectionIds[item.key] === connectionId,
      5_000,
    );
  }

  updateState((state) => {
    state.institutions = {
      ppid: ppidInstitution,
      dukcapil: dukcapilInstitution,
      dpmptsp: dpmptspInstitution,
    };
    state.connections = connectionIds;
  });

  const state = readState();
  expect(Object.keys(state.connections).sort()).toEqual(["dpmptsp", "dukcapil", "ppid"]);
});
