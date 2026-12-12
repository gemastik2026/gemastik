import { createNodeConfig } from "../../eslint.config.mjs";

const config = createNodeConfig(import.meta.dirname).map((entry) => {
  const parserOptions = entry.languageOptions?.parserOptions;
  if (!parserOptions?.projectService) return entry;
  return {
    ...entry,
    languageOptions: {
      ...entry.languageOptions,
      parserOptions: {
        projectService: false,
        project: ["./tsconfig.json", "./tsconfig.browser.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  };
});

export default config;
