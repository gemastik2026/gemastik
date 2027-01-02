import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

const runOllamaContract = process.env["RUN_OLLAMA_CONTRACT"] === "true";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      "server-only": path.resolve(__dirname, "tests/mocks/server-only.ts"),
    },
  },
  test: {
    cache: false,
    environment: "jsdom",
    globals: true,

    maxWorkers: 4,
    testTimeout: 10_000,
    setupFiles: ["./vitest.setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    exclude: [
      ...configDefaults.exclude,
      "tests/acceptance/**",
      "tests/integration/**",
      runOllamaContract ? "" : "tests/contract/ollama.test.ts",
    ],
  },
});
