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
import type { Linter, Rule, Scope } from "eslint";

const noisySecurityRules = new Set([
  "detect-non-literal-fs-filename",
  "detect-non-literal-regexp",
  "detect-object-injection",
  "detect-unsafe-regex",
]);

const securityRules: Linter.RulesRecord = {};
for (const rule of Object.keys(security.rules)) {
  if (!noisySecurityRules.has(rule)) {
    securityRules["security/" + rule] = "error";
  }
}

const securityConfig: Linter.Config = {
  files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,mts,cts}"],
  plugins: { security },
  rules: securityRules,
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

type UnusedVarsOptions = {
  args: "after-used";
  argsIgnorePattern: string;
  varsIgnorePattern: string;
  caughtErrors: "all";
  caughtErrorsIgnorePattern: string;
  destructuredArrayIgnorePattern: string;
  ignoreRestSiblings: boolean;
};

const unusedVars: ["error", UnusedVarsOptions] = [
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

const mandatoryTypeRules: Linter.RulesRecord = {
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

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function readProperty(value: unknown, key: string): unknown {
  return isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function isRuleNode(value: unknown): value is Rule.Node {
  return isRecord(value) && typeof value["type"] === "string";
}

function isModuleDecorator(context: Rule.RuleContext, decorator: unknown): boolean {
  if (!isRecord(decorator)) return false;
  const expression = decorator["expression"];
  if (!isRecord(expression) || expression["type"] !== "CallExpression") return false;
  const callee = expression["callee"];
  if (!isRecord(callee) || callee["type"] !== "Identifier" || !isRuleNode(callee)) return false;
  const identifierName = readProperty(callee, "name");
  if (typeof identifierName !== "string") return false;
  let scope: Scope.Scope | null = context.sourceCode.getScope(callee);
  while (scope) {
    const binding = scope.set.get(identifierName);
    if (binding) {
      return (
        binding.defs.length === 1 &&
        binding.defs.every((definition) => {
          if (readProperty(definition, "type") !== "ImportBinding") return false;
          const node = readProperty(definition, "node");
          if (readProperty(node, "type") !== "ImportSpecifier") return false;
          const parent = readProperty(definition, "parent");
          if (readProperty(parent, "type") !== "ImportDeclaration") return false;
          const source = readProperty(parent, "source");
          if (readProperty(source, "value") !== "@nestjs/common") return false;
          if (readProperty(parent, "importKind") === "type") return false;
          if (readProperty(node, "importKind") === "type") return false;
          return readProperty(readProperty(node, "imported"), "name") === "Module";
        })
      );
    }
    scope = scope.upper;
  }
  return false;
}

const localPlugin = {
  rules: {
    "require-nest-module-decorator": {
      meta: {
        type: "problem" as const,
        docs: { description: "Kelas modul kosong wajib memakai dekorator Module NestJS" },
        schema: [],
        messages: {
          missing:
            "Kelas kosong di berkas modul wajib memakai dekorator Module dari @nestjs/common",
        },
      },
      create(context: Rule.RuleContext): Rule.RuleListener {
        return {
          ClassDeclaration(node) {
            const body = readProperty(node, "body");
            if (!isRecord(body)) return;
            const statements = body["body"];
            if (!isUnknownArray(statements) || statements.length > 0) return;
            const decorators = readProperty(node, "decorators");
            const hasModuleDecorator =
              isUnknownArray(decorators) &&
              decorators.some((decorator) => isModuleDecorator(context, decorator));
            if (!hasModuleDecorator) {
              context.report({ node, messageId: "missing" });
            }
          },
        };
      },
    },
  },
} satisfies { rules: Record<string, Rule.RuleModule> };

const importSettings = {
  "import-x/extensions": [".ts", ".tsx", ".cts", ".mts", ".js", ".jsx", ".cjs", ".mjs"],
  "import-x/external-module-folders": ["node_modules", "node_modules/@types"],
  "import-x/parsers": {
    "@typescript-eslint/parser": [".ts", ".tsx", ".cts", ".mts"],
  },
  "import-x/resolver-next": [createTypeScriptImportResolver(), createNodeResolver()],
};

function javascript(environment: Linter.Globals): Linter.Config[] {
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

function typescript(tsconfigRootDir: string, environment: Linter.Globals): Linter.Config[] {
  const files = ["**/*.{ts,tsx,mts,cts}"];
  const strictConfigs: Linter.Config[] = [...tseslint.configs.strictTypeChecked];
  return [
    ...strictConfigs.map((config) => ({ ...config, files })),
    {
      files,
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
    },
  ];
}

function tests(environment: Linter.Globals): Linter.Config {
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

function reactRules(): Linter.Config[] {
  const reactRecommended = react.configs.flat["recommended"];
  const reactJsxRuntime = react.configs.flat["jsx-runtime"];
  if (!reactRecommended || !reactJsxRuntime) {
    throw new Error("Konfigurasi flat React tidak lengkap");
  }
  return [
    {
      ...reactRecommended,
      files: ["**/*.{jsx,tsx}"],
      settings: { react: { version: "detect" } },
    },
    {
      ...reactJsxRuntime,
      files: ["**/*.{jsx,tsx}"],
    },
    {
      ...reactHooks.configs.flat["recommended"],
      files: ["**/*.{jsx,tsx}"],
    },
    {
      ...reactRefresh.configs.vite,
      files: ["**/*.{jsx,tsx}"],
    },
  ];
}

function nextConfigs(): Linter.Config[] {
  const recommendedConfigs: Linter.Config[] = [...tseslint.configs.recommended];
  const reactRecommended = react.configs.flat["recommended"];
  if (!reactRecommended) {
    throw new Error("Konfigurasi flat React tidak tersedia");
  }
  return [
    {
      files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
      plugins: {
        react,
        "react-hooks": { meta: reactHooks.meta, rules: reactHooks.rules },
        import: importX,
        "jsx-a11y": jsxA11y,
        "@next/next": nextPlugin,
      },
      settings: {
        react: { version: "detect" },
        ...importSettings,
      },
      rules: {
        ...reactRecommended.rules,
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
    ...recommendedConfigs,
    {
      rules: {
        "@typescript-eslint/no-unused-vars": "warn",
        "@typescript-eslint/no-unused-expressions": "warn",
      },
    },
  ];
}

function hasManifestDependency(manifest: unknown, field: string, name: string): boolean {
  const dependencies = readProperty(manifest, field);
  return isRecord(dependencies) && Object.hasOwn(dependencies, name);
}

function parseJson(source: string): unknown {
  const parsed: unknown = JSON.parse(source);
  return parsed;
}

function nestConfigs(tsconfigRootDir: string): Linter.Config[] {
  const manifestPath = path.join(tsconfigRootDir, "package.json");
  const manifest: unknown = existsSync(manifestPath)
    ? parseJson(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""))
    : {};
  const usesSwagger =
    hasManifestDependency(manifest, "dependencies", "@nestjs/swagger") ||
    hasManifestDependency(manifest, "devDependencies", "@nestjs/swagger");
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

function moduleClassRules(): Linter.Config[] {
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

const configFileProject = path.join(import.meta.dirname, "tsconfig.eslint.json");

function configFileTypeScript(): Linter.Config {
  return {
    files: ["eslint.config.ts"],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        project: [configFileProject],
        projectService: false,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  };
}

export function createNodeConfig(tsconfigRootDir: string): Linter.Config[] {
  return [
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.node),
    ...typescript(tsconfigRootDir, globals.node),
    tests(globals.node),
    ...moduleClassRules(),
    configFileTypeScript(),
  ];
}

export function createNestConfig(tsconfigRootDir: string): Linter.Config[] {
  return [
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.node),
    ...nestConfigs(tsconfigRootDir),
    ...typescript(tsconfigRootDir, globals.node),
    tests(globals.node),
    ...moduleClassRules(),
    configFileTypeScript(),
  ];
}

export function createReactConfig(tsconfigRootDir: string): Linter.Config[] {
  return [
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript(globals.browser),
    ...typescript(tsconfigRootDir, globals.browser),
    ...reactRules(),
    tests(globals.browser),
    configFileTypeScript(),
  ];
}

export function createNextConfig(tsconfigRootDir: string): Linter.Config[] {
  return [
    { ignores },
    securityConfig,
    { linterOptions: { noInlineConfig: true } },
    ...javascript({ ...globals.browser, ...globals.node }),
    ...nextConfigs(),
    ...typescript(tsconfigRootDir, { ...globals.browser, ...globals.node }),
    {
      rules: {
        "@typescript-eslint/no-unused-vars": unusedVars,
      },
    },
    tests({ ...globals.browser, ...globals.node }),
    configFileTypeScript(),
  ];
}

function rootTypeScript(
  files: string[],
  project: string | string[],
  environment: Linter.Globals,
): Linter.Config[] {
  const strictConfigs: Linter.Config[] = [...tseslint.configs.strictTypeChecked];
  return [
    ...strictConfigs.map((config) => ({ ...config, files })),
    {
      files,
      languageOptions: {
        globals: environment,
        parserOptions: {
          project,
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
  ];
}

const k6Globals: Linter.Globals = {
  ...globals.node,
  __ENV: "readonly",
  __ITER: "readonly",
  __VU: "readonly",
};

const rootConfig: Linter.Config[] = [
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
  ...rootTypeScript(
    ["scripts/**/*.ts", "e2e/**/*.ts", "infra/**/*.ts", "eslint.config.ts"],
    ["./tsconfig.check.json", "./tsconfig.knowledge.json"],
    globals.node,
  ),
  ...rootTypeScript(
    ["systems/platform/tests/**/*.ts"],
    "./systems/platform/tests/tsconfig.json",
    globals.node,
  ),
  ...rootTypeScript(
    ["systems/ai-plane/tests/load/**/*.ts"],
    "./systems/ai-plane/tests/load/tsconfig.json",
    k6Globals,
  ),
  {
    ...tests(globals.node),
    files: [
      "scripts/**/*.{test,spec}.{js,mjs,cjs,ts}",
      "scripts/**/test_*.{js,mjs,cjs,ts}",
      "infra/**/*.{test,spec}.ts",
      "infra/**/tests/**/*.ts",
    ],
  },
];

export default rootConfig;
