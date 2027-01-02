import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "playwright/test";

const workDir = process.env["E2E_WORK_DIR"]?.trim();
if (!workDir || !path.isAbsolute(workDir)) {
  throw new Error("E2E_WORK_DIR wajib berupa path absolut di luar repo");
}

export default defineConfig({
  testDir: path.resolve(import.meta.dirname, "tests"),
  outputDir: path.join(workDir, "playwright-output"),
  preserveOutput: "never",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [[fileURLToPath(new URL("./playwright-reporter.ts", import.meta.url))]],
  use: {
    headless: true,
    locale: "id-ID",
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    screenshot: "off",
    trace: "off",
    video: "off",
  },
});
