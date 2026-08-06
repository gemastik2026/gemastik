import { defineConfig } from "@playwright/test";
import { loadEnv } from "vite";

const localEnv = loadEnv("test", process.cwd(), "");
for (const [key, value] of Object.entries(localEnv)) {
  if (process.env[key] === undefined) process.env[key] = value;
}

const CREATOR_OLLAMA_URL = "http://127.0.0.1:11435";
const CREATOR_MCP_PORT = 11436;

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
      env: {
        SKILL_CREATOR_ENABLED: "true",
        OLLAMA_BASE_URL: CREATOR_OLLAMA_URL,
        OLLAMA_MODEL: "gemma4:e2b-it-bf16",
      },
    },
    {
      // Creator shell isolation is exercised by platform-web's Bubblewrap
      // runtime; Playwright only supplies the model and read-only MCP fixtures.
      command: "tsx tests/e2e/helpers/creator-model-server.ts",
      wait: { stdout: /CREATOR_MODEL_READY/ },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "tsx tests/e2e/helpers/evaluation-mcp-server.ts",
      wait: { stdout: /EVALUATION_MCP_READY/ },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
