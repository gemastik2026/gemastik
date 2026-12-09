import js from "@eslint/js";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

/*
 * Shared flat ESLint configuration for the eight Gemastik workspaces.
 *
 * Each workspace keeps a tiny eslint.config.mjs that calls one of the
 * factories below with its own directory as tsconfigRootDir. Keeping the
 * rules here guarantees that Node, Vite/React, and Next.js workspaces use
 * the same TypeScript strictness and warning policy.
 */

const ignores = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.next/**",
  "**/coverage/**",
  "**/playwright-report/**",
  "**/test-results/**",
  "**/.playwright/**",
  "**/.playwright-cli/**",
  "**/.cache/**",
  "**/*.tsbuildinfo",
  "**/next-env.d.ts",
  "**/database.types.ts",
  "**/tests/fixtures/**",
];

const unusedVars = [
  "error",
  {
    args: "after-used",
    argsIgnorePattern: "^_",
    varsIgnorePattern: "^_",
    caughtErrors: "all",
    caughtErrorsIgnorePattern: "^_",
    destructuredArrayIgnorePattern: "^_",
    ignoreRestSiblings: true,
  },
];

function javascript(environment) {
  return [
    {
      ...js.configs.recommended,
      files: ["**/*.{js,mjs,jsx}"],
      languageOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        parserOptions: { ecmaFeatures: { jsx: true } },
        globals: environment,
      },
    },
    {
      ...js.configs.recommended,
      files: ["**/*.cjs"],
      languageOptions: {
        ecmaVersion: "latest",
        sourceType: "commonjs",
        globals: environment,
      },
    },
  ];
}

function typescript(tsconfigRootDir, environment) {
  return {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      globals: environment,
      parserOptions: {
        projectService: true,
        tsconfigRootDir,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": unusedVars,
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
    },
  };
}

function tests(environment) {
  return {
    files: ["**/*.{test,spec}.{js,mjs,cjs,jsx,ts,tsx}", "**/tests/**/*.{js,mjs,cjs,jsx,ts,tsx}"],
    languageOptions: {
      globals: {
        ...environment,
        ...globals.vitest,
        // k6 load-test globals used by tests/load/*.js
        __ENV: "readonly",
        __ITER: "readonly",
        __VU: "readonly",
      },
    },
    rules: {
      /*
       * Test doubles are intentionally dynamically shaped: fixtures build
       * partial Supabase/HTTP clients, `vi.fn()` stubs are untyped on
       * purpose, and async stubs frequently exist only to satisfy a
       * promise-returning signature. Enforcing the strict type-checked
       * rules here only produces noise, so they are relaxed for tests
       * while the rules that catch real mistakes (unused code, floating
       * promises, deprecations) stay enabled.
       */
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-spread": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
      "@typescript-eslint/only-throw-error": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/unbound-method": "off",
    },
  };
}

function reactRules() {
  return [
    {
      ...react.configs.flat.recommended,
      files: ["**/*.{jsx,tsx}"],
      settings: { react: { version: "detect" } },
    },
    {
      ...react.configs.flat["jsx-runtime"],
      files: ["**/*.{jsx,tsx}"],
    },
    {
      ...reactHooks.configs.flat.recommended,
      files: ["**/*.{jsx,tsx}"],
    },
    {
      ...reactRefresh.configs.vite,
      files: ["**/*.{jsx,tsx}"],
    },
  ];
}

export function createNodeConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    ...javascript(globals.node),
    typescript(tsconfigRootDir, globals.node),
    tests(globals.node),
  );
}

export function createReactConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    ...javascript(globals.browser),
    typescript(tsconfigRootDir, globals.browser),
    ...reactRules(),
    tests(globals.browser),
  );
}

export function createNextConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    ...javascript({ ...globals.browser, ...globals.node }),
    ...nextVitals,
    ...nextTypescript,
    typescript(tsconfigRootDir, { ...globals.browser, ...globals.node }),
    {
      rules: {
        "@typescript-eslint/no-unused-vars": unusedVars,
      },
    },
    tests({ ...globals.browser, ...globals.node }),
  );
}
