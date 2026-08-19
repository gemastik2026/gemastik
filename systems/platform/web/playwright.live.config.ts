import { defineConfig } from "@playwright/test";
import { loadEnv } from "vite";

const localEnv = loadEnv("test", process.cwd(), "");
for (const [key, value] of Object.entries(localEnv)) {
  if (process.env[key] === undefined) process.env[key] = value;
}

const liveOllamaUrl = process.env.CREATOR_LIVE_OLLAMA_URL ?? "http://ai-plane-tunnel:11434";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 900_000,
  fullyParallel: false,
  workers: 1,
  reporter: "line",
  use: {
    baseURL: "http://localhost:3000",
    actionTimeout: 60_000,
    navigationTimeout: 90_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { browserName: "chromium", viewport: { width: 1440, height: 1000 } },
    },
  ],
  // The production live gate sets PLAYWRIGHT_LIVE_REUSE_ONLY so Playwright
  // cannot start the local dev server (which may bind the deterministic
  // fixture tunnel). Without that flag, local contributors can still run the
  // spec against a dev server as a convenience.
  ...(process.env.PLAYWRIGHT_LIVE_REUSE_ONLY === "true"
    ? {}
    : {
        webServer: {
          command: "npm run dev -- --hostname 127.0.0.1",
          url: "http://localhost:3000",
          reuseExistingServer: true,
          timeout: 180_000,
          env: {
            SKILL_CREATOR_ENABLED: "true",
            OLLAMA_BASE_URL: liveOllamaUrl,
            OLLAMA_MODEL: "gemma4:26b",
          },
        },
      }),
});
