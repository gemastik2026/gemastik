import { defineConfig } from "@playwright/test";
import { loadEnv } from "vite";

const localEnv = loadEnv("test", process.cwd(), "");
for (const [key, value] of Object.entries(localEnv)) {
  if (process.env[key] === undefined) process.env[key] = value;
}

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 600_000,
  fullyParallel: false,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: "http://localhost:3000",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { browserName: "chromium", viewport: { width: 1440, height: 1000 } },
    },
    {
      name: "mobile-chromium",
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: [
    {
      command: "npm run dev -- --hostname 127.0.0.1",
      url: "http://localhost:3000",
      reuseExistingServer: true,
      timeout: 120_000,
      env: { EVALUATOR_BASE_URL: "http://127.0.0.1:9631" },
    },
    {
      command: "tsx tests/e2e/helpers/skill-generator-server.ts",
      port: 11435,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "tsx tests/e2e/helpers/skill-evaluator-server.ts",
      port: 9631,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "tsx tests/e2e/helpers/evaluation-mcp-server.ts",
      port: 11436,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
