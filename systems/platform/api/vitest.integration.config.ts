import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    cache: false,
    include: ["test/integration/**/*.test.ts"],
    globalSetup: [fileURLToPath(new URL("./test/integration-global-setup.ts", import.meta.url))],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
