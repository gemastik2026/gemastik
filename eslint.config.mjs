import security from "eslint-plugin-security";
import js from "@eslint/js";
import nestjsTyped from "@darraghor/eslint-plugin-nestjs-typed";
import nextPlugin from "@next/eslint-plugin-next";
import react from "@ysknsid25/eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import importX, { createNodeResolver } from "eslint-plugin-import-x";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import globals from "globals";
import tseslint from "typescript-eslint";

const noisySecurityRules = new Set([
  "detect-non-literal-fs-filename",
  "detect-non-literal-regexp",
  "detect-object-injection",
  "detect-unsafe-regex",
]);

const securityConfig = {
  files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,mts,cts}"],
  plugins: { security },
  rules: Object.fromEntries(
    Object.keys(security.rules)
      .filter((rule) => !noisySecurityRules.has(rule))
      .map((rule) => ["security/" + rule, "error"]),
  ),
};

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
  "**/.data/**",
  "**/.worktrees/**",
  "**/.venv/**",
  "**/.ruff_cache/**",
  "**/__pycache__/**",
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

const mandatoryTypeRules = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-unsafe-assignment": "error",
  "@typescript-eslint/no-unsafe-argument": "error",
  "@typescript-eslint/no-unsafe-call": "error",
  "@typescript-eslint/no-unsafe-member-access": "error",
  "@typescript-eslint/no-unsafe-return": "error",
  "@typescript-eslint/no-unsafe-type-assertion": "error",
  "@typescript-eslint/no-unsafe-unary-minus": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/switch-exhaustiveness-check": "error",
};

const localPlugin = {
  rules: {
    "require-nest-module-decorator": {
      meta: {
        type: "problem",
        docs: { description: "Kelas modul kosong wajib memakai dekorator Module NestJS" },
        schema: [],
        messages: {
          missing:
            "Kelas kosong di berkas modul wajib memakai dekorator Module dari @nestjs/common",
        },
      },
      create(context) {
        function isModuleDecorator(decorator) {
          const expression = decorator.expression;
          if (expression.type !== "CallExpression" || expression.callee.type !== "Identifier")
            return false;
          const identifier = expression.callee;
          for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
            const binding = scope.set.get(identifier.name);
            if (!binding) continue;
            return (
              binding.defs.length === 1 &&
              binding.defs.every(
                ({ type, node, parent }) =>
                  type === "ImportBinding" &&
                  node.type === "ImportSpecifier" &&
                  parent?.source.value === "@nestjs/common" &&
                  parent.importKind !== "type" &&
                  node.importKind !== "type" &&
                  node.imported.name === "Module",
              )
            );
          }
          return false;
        }
        return {
          ClassDeclaration(node) {
            if (!node.body || node.body.body.length > 0) return;
            if (!(node.decorators ?? []).some(isModuleDecorator)) {
              context.report({ node, messageId: "missing" });
            }
          },
        };
      },
    },
  },
};

const importSettings = {
  "import-x/extensions": [".ts", ".tsx", ".cts", ".mts", ".js", ".jsx", ".cjs", ".mjs"],
  "import-x/external-module-folders": ["node_modules", "node_modules/@types"],
  "import-x/parsers": {
    "@typescript-eslint/parser": [".ts", ".tsx", ".cts", ".mts"],
  },
  "import-x/resolver-next": [createTypeScriptImportResolver(), createNodeResolver()],
};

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
      rules: {
        ...js.configs.recommended.rules,
        "no-unused-vars": "error",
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
      rules: {
        ...js.configs.recommended.rules,
        "no-unused-vars": "error",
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
      ...mandatoryTypeRules,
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
        __ENV: "readonly",
        __ITER: "readonly",
        __VU: "readonly",
      },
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

function nextConfigs() {
  return [
    {
      files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
      plugins: {
        react,
        "react-hooks": reactHooks,
        import: importX,
        "jsx-a11y": jsxA11y,
        "@next/next": nextPlugin,
      },
      settings: {
        react: { version: "detect" },
        ...importSettings,
      },
      rules: {
        ...react.configs.flat.recommended.rules,
        ...reactHooks.configs.flat.recommended.rules,
        ...nextPlugin.configs.recommended.rules,
        ...nextPlugin.configs["core-web-vitals"].rules,
        "import/no-anonymous-default-export": "warn",
        "react/no-unknown-property": "off",
        "react/react-in-jsx-scope": "off",
        "react/prop-types": "off",
        "jsx-a11y/alt-text": [
          "warn",
          {
            elements: ["img"],
            img: ["Image"],
          },
        ],
        "jsx-a11y/aria-props": "warn",
        "jsx-a11y/aria-proptypes": "warn",
        "jsx-a11y/aria-unsupported-elements": "warn",
        "jsx-a11y/role-has-required-aria-props": "warn",
        "jsx-a11y/role-supports-aria-props": "warn",
        "react/jsx-no-target-blank": "off",
      },
    },
    ...tseslint.configs.recommended.map((entry) => ({
      ...entry,
      files: ["**/*.{ts,tsx}"],
    })),
    {
      files: ["**/*.{ts,tsx}"],
      plugins: { "@typescript-eslint": tseslint.plugin },
      rules: {
        "@typescript-eslint/no-unused-vars": "warn",
        "@typescript-eslint/no-unused-expressions": "warn",
      },
    },
  ];
}

function nestConfigs(tsconfigRootDir) {
  const manifestPath = path.join(tsconfigRootDir, "package.json");
  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""))
    : {};
  const usesSwagger =
    Object.hasOwn(manifest.dependencies ?? {}, "@nestjs/swagger") ||
    Object.hasOwn(manifest.devDependencies ?? {}, "@nestjs/swagger");
  const configs = nestjsTyped.configs.flatRecommended.map((entry) => ({
    ...entry,
    files: ["**/*.ts"],
  }));
  if (!usesSwagger) {
    configs.push(
      ...nestjsTyped.configs.flatNoSwagger.map((entry) => ({
        ...entry,
        files: ["**/*.ts"],
      })),
    );
  }
  return configs;
}

function moduleClassRules() {
  return [
    {
      files: ["**/*.module.ts"],
      plugins: { "@typescript-eslint": tseslint.plugin, local: localPlugin },
      rules: {
        "@typescript-eslint/no-extraneous-class": ["error", { allowWithDecorator: true }],
        "local/require-nest-module-decorator": "error",
      },
    },
  ];
}

export function createNodeConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.node),
    typescript(tsconfigRootDir, globals.node),
    tests(globals.node),
    ...moduleClassRules(),
  );
}

export function createNestConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.node),
    ...nestConfigs(tsconfigRootDir),
    typescript(tsconfigRootDir, globals.node),
    tests(globals.node),
    ...moduleClassRules(),
  );
}

export function createReactConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.browser),
    typescript(tsconfigRootDir, globals.browser),
    ...reactRules(),
    tests(globals.browser),
  );
}

export function createNextConfig(tsconfigRootDir) {
  return tseslint.config(
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript({ ...globals.browser, ...globals.node }),
    ...nextConfigs(),
    typescript(tsconfigRootDir, { ...globals.browser, ...globals.node }),
    tests({ ...globals.browser, ...globals.node }),
  );
}

const rootConfig = tseslint.config(
  {
    ignores: [
      ...ignores,
      "packages/mcp-apps/**",
      "systems/platform/web/**",
      "systems/platform/api/**",
      "systems/ppid/api/**",
      "systems/ppid/mcp-server/**",
      "systems/ppid/web/**",
      "systems/dukcapil/api/**",
      "systems/dukcapil/mcp-server/**",
      "systems/dpmptsp/api/**",
      "systems/dpmptsp/mcp-server/**",
      "node_modules/**",
      ".next/**",
    ],
  },
  securityConfig,
  { linterOptions: { noInlineConfig: true } },
  ...javascript({
    ...globals.node,
    ...globals.browser,
    __ENV: "readonly",
    __ITER: "readonly",
    __VU: "readonly",
  }),
  {
    files: ["scripts/**/*.ts"],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        project: "./tsconfig.check.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      ...mandatoryTypeRules,
      "@typescript-eslint/no-unused-vars": unusedVars,
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
    },
  },
  {
    ...tests(globals.node),
    files: ["scripts/**/*.{test,spec}.{js,mjs,cjs,ts}", "scripts/**/test_*.{js,mjs,cjs,ts}"],
  },
);

export default rootConfig;
