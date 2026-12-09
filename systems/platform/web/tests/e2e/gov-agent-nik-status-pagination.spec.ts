import { expect, test, type Page } from "@playwright/test";

const enabled = process.env.RUN_NIK_STATUS_E2E === "true";
const syntheticNik = process.env.NIK_STATUS_E2E_NIK ?? "3201234500000001";

async function openAgent(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /ceritakan kebutuhan anda kepada gov-agent/i }).click();
  const dialog = page.getByRole("dialog", { name: /gov-agent/i });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Gov-Agent NIK status history", () => {
  test.skip(!enabled, "Set RUN_NIK_STATUS_E2E=true to run against the seeded local stack.");

  test("looks up the latest page and continues to the next page without echoing NIK", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    test.setTimeout(180_000);

    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });

    const dialog = await openAgent(page);
    const composer = dialog.getByRole("textbox", { name: /ketik pertanyaan anda/i });
    await composer.fill(
      `Saya lupa tiket. Cek semua riwayat permohonan informasi dengan NIK ${syntheticNik}.`,
    );
    await composer.press("Enter");

    const firstAssistant = dialog.getByTestId("message-text").last();
    await expect(firstAssistant).toContainText(/riwayat|status/i, { timeout: 120_000 });
    await expect(firstAssistant).toContainText(/halaman berikutnya|page 2|masih ada/i);
    await expect(firstAssistant).not.toContainText(syntheticNik);
    await expect(
      dialog.getByText(/041\/PPID\/VIII\/2026|DKP-2026-006|DPM-2026-006/).first(),
    ).toBeVisible();

    await composer.fill("Tampilkan halaman berikutnya.");
    await composer.press("Enter");
    const secondAssistant = dialog.getByTestId("message-text").last();
    await expect(secondAssistant).toContainText(/036\/PPID\/VIII\/2026|DKP-2026-001|DPM-2026-001/, {
      timeout: 120_000,
    });
    await expect(secondAssistant).not.toContainText(syntheticNik);
    expect(consoleErrors).toEqual([]);
  });
});
