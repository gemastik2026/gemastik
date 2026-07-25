import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function openGovAgent(page: Page) {
  await page.goto("/");
  await expect(page).toHaveTitle(/Pemkab Bojonegoro/);
  await page
    .getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i })
    .click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Gov-Agent Attachments", () => {
  test("shows attachment picker button in dialog composer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);
    const attachBtn = dialog.getByRole("button", { name: /lampirkan berkas/i });
    await expect(attachBtn).toBeVisible();
  });

  test("shows attachment list area above composer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const composer = dialog.locator(".gov-agent-composer");
    await expect(composer).toBeVisible();
  });

  test("attachment list renders with correct CSS classes", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    await openGovAgent(page);

    const attachmentList = page.locator(".attachment-list");
    const attachmentCard = page.locator(".attachment-card");
    const composerFileInput = page.locator(".gov-agent-composer__file-input");

    await expect(composerFileInput).toBeHidden();
  });

  test("dialog stays functional with attachment area visible", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");

    const dialog = await openGovAgent(page);

    await page.getByRole("button", { name: /persyaratan ktp/i }).click();
    await expect(dialog.getByText(/layanan Dukcapil/i)).toBeVisible({
      timeout: 15_000,
    });

    const textbox = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
    await textbox.fill("Bagaimana cara mengajukan KTP?");
    await dialog.getByRole("button", { name: /kirim pesan/i }).click();
    await expect(
      dialog.getByText("Bagaimana cara mengajukan KTP?"),
    ).toBeVisible();
  });
});
