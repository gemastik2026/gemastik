import { mergeConfig, defineConfig } from "vitest/config";

import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      cache: false,
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
    },
  }),
);
