import { createNodeConfig } from "../../eslint.config.ts";

const config = createNodeConfig(import.meta.dirname).map((entry) => {
  const parserOptions: unknown = entry.languageOptions?.["parserOptions"];
  if (
    typeof parserOptions !== "object" ||
    parserOptions === null ||
    !("projectService" in parserOptions) ||
    !parserOptions.projectService
  ) {
    return entry;
  }
  return {
    ...entry,
    languageOptions: {
      ...entry.languageOptions,
      parserOptions: {
        projectService: false,
        project: ["./tsconfig.json", "./tsconfig.browser.json", "./scripts/tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  };
});

export default config;
