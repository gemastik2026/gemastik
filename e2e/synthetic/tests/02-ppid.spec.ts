import { expect, test } from "playwright/test";
import {
  config,
  isRecord,
  isUnknownArray,
  openGovAgent,
  readState,
  responseJson,
  updateState,
  waitFor,
} from "../helpers/harness.ts";

test("PPID: warga mengonfirmasi permohonan melalui chat, petugas memproses, warga melihat status", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const cfg = config();
  const citizenContext = await browser.newContext({
    viewport: { width: 1360, height: 960 },
    locale: "id-ID",
  });
  const citizenPage = await citizenContext.newPage();
  const pageErrors: string[] = [];
  citizenPage.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await citizenPage.goto(cfg.platformWebUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await openGovAgent(citizenPage);
    const composer = citizenPage.getByLabel("Ketik pertanyaan Anda");
    await composer.waitFor({ timeout: 30_000 });
    await composer.fill("Saya ingin mengajukan permohonan informasi ke PPID");
    await citizenPage.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    const offer = citizenPage
      .locator('[data-testid="review-card"][data-kind="service_offer"]')
      .filter({ hasText: "Permohonan Informasi" })
      .last();
    try {
      await offer.waitFor({ timeout: 180_000 });
    } catch (error) {
      const messages = await citizenPage
        .locator('[data-testid="gov-agent-message"]')
        .allInnerTexts()
        .catch(() => []);
      const tail = messages.slice(-3).join(" | ").replace(/\s+/g, " ").slice(-1500);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${detail}\nPesan terakhir gov-agent: ${tail || "(kosong)"}`);
    }
    await offer.getByRole("button", { name: /^Aktifkan Permohonan Informasi/ }).click();
    await citizenPage
      .getByTestId("active-service")
      .filter({ hasText: "Permohonan Informasi" })
      .waitFor({ timeout: 180_000 });
    const frame = citizenPage.frameLocator('iframe[title="Aplikasi formulir layanan"]');
    await frame.getByLabel(/Nama lengkap/).waitFor({ timeout: 60_000 });
    await frame.getByLabel(/Nama lengkap/).fill(`Warga Sintetis ${cfg.runId}`);
    await frame.getByLabel(/^NIK/).fill("3515012345678901");
    await frame.getByLabel(/Alamat/).fill("Jalan Sintetis Nomor 1, Bojonegoro");
    await frame.getByLabel(/Pekerjaan/).fill("Penguji Perangkat Lunak");
    await frame.getByLabel(/Nomor telepon/).fill("081234567890");
    await frame.getByLabel(/Email/).fill(`warga-${cfg.runId}@example.test`);
    await frame
      .getByLabel(/Rincian informasi/)
      .fill(`Permohonan informasi sintetis ${cfg.runId} untuk pengujian.`);
    await frame.getByLabel(/Tujuan penggunaan/).fill("Verifikasi alur end to end sintetis");
    await frame.getByLabel(/Cara memperoleh/).selectOption("salinan");
    await frame.getByLabel(/Cara mendapatkan salinan/).selectOption("email");
    await citizenPage.locator("#form-doc-ktp").setInputFiles({
      name: "ktp-sintetis.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
    await citizenPage.locator("#form-doc-button-ktp").waitFor({ timeout: 30_000 });
    await citizenPage.waitForTimeout(1_500);
    await citizenPage.getByRole("button", { name: "Kirim", exact: true }).click();
    const receipt = citizenPage.getByRole("dialog", { name: "Pengiriman berhasil" });
    await receipt.waitFor({ timeout: 180_000 });
    const ticket = (await receipt.locator(".form-receipt__number").innerText()).trim();
    expect(ticket).toMatch(/^\d{3}\/PPID\/[A-Z]+\/\d{4}$/);
    updateState((state) => {
      state.ppidTicket = ticket;
    });
    await receipt.getByRole("button", { name: "OK", exact: true }).click();

    const officerContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: "id-ID",
    });
    const officerPage = await officerContext.newPage();
    try {
      await officerPage.goto(`${cfg.ppidWebUrl}/admin/login`, { waitUntil: "domcontentloaded" });
      await officerPage.locator("#admin-username").fill(cfg.ppidAdmin.username);
      await officerPage.locator("#admin-password").fill(cfg.ppidAdmin.password);
      await Promise.all([
        officerPage.waitForURL((url) => url.pathname === "/admin", { timeout: 60_000 }),
        officerPage.getByRole("button", { name: "Masuk", exact: true }).click(),
      ]);
      await officerPage.goto(
        `${cfg.ppidWebUrl}/admin/permohonan/antrian?search=${encodeURIComponent(ticket)}`,
        { waitUntil: "domcontentloaded" },
      );
      const row = officerPage.getByRole("row").filter({ hasText: ticket }).first();
      await row.waitFor({ timeout: 30_000 });
      await row.getByRole("link", { name: "Detail", exact: true }).click();
      await officerPage.waitForURL(/\/admin\/permohonan\/\d+$/, { timeout: 30_000 });
      await officerPage.getByRole("heading", { name: "Detail Permohonan", exact: true }).waitFor();
      const requestId = officerPage.url().split("/").at(-1) ?? "";
      await officerPage.getByRole("button", { name: "Mulai Proses", exact: true }).click();
      await officerPage
        .getByRole("button", { name: "Setujui", exact: true })
        .waitFor({ timeout: 30_000 });
      const detailResponse = await officerContext.request.get(
        `${cfg.ppidWebUrl}/api/admin/permohonan/${requestId}`,
      );
      expect(detailResponse.ok(), "detail permohonan admin tidak dapat dibaca").toBeTruthy();
      const detailRaw: unknown = await responseJson(detailResponse);
      if (!isRecord(detailRaw)) throw new Error("Detail permohonan admin bukan objek");
      const berkasValue = detailRaw["berkas"];
      const berkas: unknown[] = isUnknownArray(berkasValue) ? berkasValue : [];
      const ktp = berkas.find((entry) => isRecord(entry) && entry["jenis_berkas"] === "ktp");
      const ktpId = isRecord(ktp) && typeof ktp["id"] === "number" ? ktp["id"] : null;
      expect(ktpId, "berkas KTP pemohon tidak ditemukan").not.toBeNull();
      const download = await officerContext.request.get(
        `${cfg.ppidWebUrl}/api/admin/berkas/${String(ktpId)}/download`,
      );
      expect(download.status(), "petugas berwenang harus dapat mengunduh KTP").toBe(200);
      expect(download.headers()["content-type"] ?? "").toContain("image/png");

      await officerPage.getByRole("button", { name: "Setujui", exact: true }).click();
      const dialog = officerPage.getByRole("dialog").last();
      await dialog.waitFor({ timeout: 30_000 });
      await dialog.locator("#admin-response").fill(`Disetujui secara sintetis ${cfg.runId}.`);
      await dialog.getByRole("button", { name: "Konfirmasi persetujuan", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
      await officerPage
        .getByText("Disetujui", { exact: true })
        .first()
        .waitFor({ timeout: 30_000 });
    } finally {
      await officerContext.close();
    }

    const chatTabBeforeStatus = citizenPage.getByRole("tab", { name: /^Chat$/ });
    if (
      (await chatTabBeforeStatus.count()) > 0 &&
      (await chatTabBeforeStatus.getAttribute("aria-selected")) !== "true"
    ) {
      await chatTabBeforeStatus.click();
    }
    await composer.fill(`cek status tiket ${ticket}`);
    await citizenPage.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    const statusOffer = citizenPage
      .locator('[data-testid="review-card"][data-kind="service_offer"]')
      .filter({ hasText: "Status PPID" })
      .last();
    await statusOffer.waitFor({ timeout: 180_000 });
    await statusOffer.getByRole("button", { name: /(?:Aktifkan|Beralih ke) Status PPID/ }).click();
    await citizenPage
      .getByTestId("active-service")
      .filter({ hasText: "Status PPID" })
      .waitFor({ timeout: 180_000 });
    const chatTab = citizenPage.getByRole("tab", { name: /^Chat$/ });
    if ((await chatTab.count()) > 0 && (await chatTab.getAttribute("aria-selected")) !== "true") {
      await chatTab.click();
    }
    await composer.fill(`cek status tiket ${ticket}`);
    await citizenPage.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    const statusMessage = citizenPage
      .locator('[data-testid="gov-agent-message"]')
      .filter({ hasText: ticket })
      .filter({ hasText: "Disetujui" })
      .last();
    await statusMessage.waitFor({ timeout: 180_000 });
    await waitFor(
      "pesan status PPID tampil",
      async () => {
        const text = (await statusMessage.innerText()).replace(/\s+/g, " ");
        return text.includes("Disetujui") && text.includes(ticket);
      },
      30_000,
    );
    expect(pageErrors).toEqual([]);
    expect(readState().ppidTicket).toBe(ticket);
  } finally {
    await citizenContext.close();
  }
});
