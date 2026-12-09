import { expect, test } from "@playwright/test";
import { login } from "./helpers/platform-fixture";

const email = process.env.WORKSPACE_E2E_EMAIL;
const password = process.env.WORKSPACE_E2E_PASSWORD;

test.describe("PPID workspace overview", () => {
  test("authenticated hard navigation renders the workspace overview without runtime errors", async ({
    page,
  }) => {
    test.skip(
      !email || !password,
      "Set WORKSPACE_E2E_EMAIL and WORKSPACE_E2E_PASSWORD for the real-account smoke test.",
    );
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    await login(page, email!, password);
    await page.goto("/workspace/ppid", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/workspace\/ppid$/);
    await expect(page.getByRole("heading", { name: "Ringkasan workspace" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Aktivitas terbaru" })).toBeVisible();
    await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Ringkasan workspace" })).toBeVisible();
    expect(
      errors.filter((message) => !message.includes("cannot have a negative time stamp")),
    ).toEqual([]);
  });

  test("authenticated hard navigation renders the workspace audit without runtime errors", async ({
    page,
  }) => {
    test.skip(
      !email || !password,
      "Set WORKSPACE_E2E_EMAIL and WORKSPACE_E2E_PASSWORD for the real-account smoke test.",
    );
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    await login(page, email!, password);
    await page.goto("/workspace/ppid/audit", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/workspace\/ppid\/audit$/);
    await expect(page.getByRole("heading", { name: "Audit aktivitas" })).toBeVisible();
    await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);
    expect(
      errors.filter((message) => !message.includes("cannot have a negative time stamp")),
    ).toEqual([]);
  });
});
