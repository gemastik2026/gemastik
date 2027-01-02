import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    cache: false,
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    globalSetup: ["test/global-setup.ts"],
    sequence: { concurrent: false },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
