import path from "node:path";
import { execFileSync } from "node:child_process";
import { stringifyJson } from "../lib/json.ts";

type JsonRecord = Record<string, unknown>;

export interface WorkspaceManifestData {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

export interface ManifestData extends WorkspaceManifestData {
  workspaces: string[];
  __workspaceManifests: Record<string, WorkspaceManifestData>;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function stringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(value)) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return isUnknownArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function normalizeWorkspaceManifest(value: unknown): WorkspaceManifestData {
  const source = asRecord(value);
  return {
    scripts: stringRecord(source["scripts"]),
    devDependencies: stringRecord(source["devDependencies"]),
    dependencies: stringRecord(source["dependencies"]),
    optionalDependencies: stringRecord(source["optionalDependencies"]),
    peerDependencies: stringRecord(source["peerDependencies"]),
  };
}

export function normalizeManifest(value: unknown): ManifestData {
  const source = asRecord(value);
  const nested = asRecord(source["__workspaceManifests"]);
  const workspaceManifests: Record<string, WorkspaceManifestData> = {};
  for (const [name, manifest] of Object.entries(nested)) {
    workspaceManifests[name] = normalizeWorkspaceManifest(manifest);
  }
  return {
    ...normalizeWorkspaceManifest(source),
    workspaces: stringArray(source["workspaces"]),
    __workspaceManifests: workspaceManifests,
  };
}

function nestedRecord(value: unknown, keys: string[]): JsonRecord {
  let current: unknown = value;
  for (const key of keys) {
    if (!isRecord(current)) return {};
    current = Object.getOwnPropertyDescriptor(current, key)?.value;
  }
  return asRecord(current);
}

function renamedTsPath(value: string): string | null {
  if (/\.mjs$/i.test(value)) return value.replace(/\.mjs$/i, ".ts");
  if (/(?:^|\/)eslint\.config\.[cm]?js$/i.test(value)) {
    return value.replace(/\.[cm]?js$/i, ".ts");
  }
  return null;
}

export function isEslintConfigFile(file: string): boolean {
  return /(?:^|\/)eslint\.config\.[cm]?[jt]s$/i.test(file);
}

export function resolveCandidateFile(
  file: string,
  candidateFiles: Iterable<string>,
): string | null {
  const candidates = new Set<string>(candidateFiles);
  if (candidates.has(file)) return file;
  const renamed = renamedTsPath(file);
  return renamed && candidates.has(renamed) ? renamed : null;
}

export const EXPECTED_TOOL_VERSIONS = {
  "@darraghor/eslint-plugin-nestjs-typed": "7.2.5",
  "@eslint/js": "10.0.1",
  "@next/eslint-plugin-next": "16.5.3",
  "@typescript-eslint/parser": "8.64.0",
  "@ysknsid25/eslint-plugin-react": "1.0.1",
  "class-validator": "0.14.3",
  eslint: "10.17.0",
  "eslint-import-resolver-typescript": "4.4.6",
  "eslint-plugin-import-x": "4.20.4",
  "eslint-plugin-jsx-a11y-x": "0.2.1",
  "eslint-plugin-react-hooks": "7.1.1",
  "eslint-plugin-react-refresh": "0.5.8",
  "eslint-plugin-security": "4.2.1",
  knip: "6.57.0",
  prettier: "3.10.2",
  typescript: "6.0.3",
  "typescript-eslint": "8.64.0",
} as const;

export const EXPECTED_RUNTIME_TOOLS: Readonly<Record<string, string>> = {
  ruff: "0.14.0",
  ty: "1.5.0",
  "pip-audit": "2.10.1",
  sqlfluff: "4.6.0",
  hadolint: "2.16.1",
  node: "22",
  npm: "10",
};

export const REQUIRED_TS_OPTIONS: Readonly<Record<string, boolean>> = {
  strict: true,
  noImplicitAny: true,
  strictNullChecks: true,
  useUnknownInCatchVariables: true,
  strictBindCallApply: true,
  strictFunctionTypes: true,
  strictPropertyInitialization: true,
  noImplicitThis: true,
  strictBuiltinIteratorReturn: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noPropertyAccessFromIndexSignature: true,
  noFallthroughCasesInSwitch: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noUncheckedSideEffectImports: true,
  forceConsistentCasingInFileNames: true,
  skipLibCheck: false,
  allowUnreachableCode: false,
  allowUnusedLabels: false,
};

const STRICT_FAMILY = new Set([
  "noImplicitAny",
  "strictNullChecks",
  "useUnknownInCatchVariables",
  "strictBindCallApply",
  "strictFunctionTypes",
  "strictPropertyInitialization",
  "noImplicitThis",
  "strictBuiltinIteratorReturn",
]);

export const MANDATORY_ESLINT_RULES = [
  "@typescript-eslint/no-explicit-any",
  "@typescript-eslint/no-unsafe-assignment",
  "@typescript-eslint/no-unsafe-argument",
  "@typescript-eslint/no-unsafe-call",
  "@typescript-eslint/no-unsafe-member-access",
  "@typescript-eslint/no-unsafe-return",
  "@typescript-eslint/no-unsafe-type-assertion",
  "@typescript-eslint/no-unsafe-unary-minus",
  "@typescript-eslint/no-non-null-assertion",
  "@typescript-eslint/no-floating-promises",
  "@typescript-eslint/no-misused-promises",
  "@typescript-eslint/switch-exhaustiveness-check",
];

export const NEST_RULE_PROBES = [
  "@darraghor/nestjs-typed/injectable-should-be-provided",
  "@darraghor/nestjs-typed/no-duplicate-decorators",
];

export function stripJsonComments(text: string): string {
  let result = "";
  let inString = false;
  let quote = "";
  let escaped = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) inString = false;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      result += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      index += 2;
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) {
        index += 1;
      }
      index += 2;
      continue;
    }
    result += char;
    index += 1;
  }
  return result.replace(/,\s*([}\]])/g, "$1");
}

export function parseJsonc(text: string): unknown {
  const parsed: unknown = JSON.parse(stripJsonComments(text).replace(/^\uFEFF/, ""));
  return parsed;
}

export function resolveTsConfigOptions(
  file: string,
  readFile: (file: string) => string | null | undefined,
  seen = new Set<string>(),
): JsonRecord {
  if (seen.has(file)) return {};
  seen.add(file);
  const text = readFile(file);
  if (text === null || text === undefined) return {};
  let parsed: unknown;
  try {
    parsed = parseJsonc(text);
  } catch {
    return {};
  }
  const config = asRecord(parsed);
  let options: JsonRecord = {};
  const extendsValue = config["extends"];
  const parents: unknown[] = isUnknownArray(extendsValue)
    ? extendsValue
    : extendsValue
      ? [extendsValue]
      : [];
  for (const parent of parents) {
    if (typeof parent !== "string" || !parent.startsWith(".")) continue;
    let parentPath = path.posix.normalize(path.posix.join(path.posix.dirname(file), parent));
    if (!parentPath.endsWith(".json")) parentPath += ".json";
    options = {
      ...options,
      ...resolveTsConfigOptions(parentPath, readFile, new Set(seen)),
    };
  }
  const compilerOptions = config["compilerOptions"];
  options = { ...options, ...(isRecord(compilerOptions) ? compilerOptions : {}) };
  const references = config["references"];
  const files = config["files"];
  const include = config["include"];
  const hasReferences = Array.isArray(references) && references.length > 0;
  const hasInputs =
    Array.isArray(files) && files.length > 0
      ? true
      : Array.isArray(include) && include.length > 0
        ? true
        : !hasReferences && files === undefined && include === undefined;
  return { ...options, __solutionOnly: hasReferences && !hasInputs };
}

export function effectiveTsOption(options: JsonRecord, key: string): boolean | undefined {
  const value = options[key];
  if (key in options && typeof value === "boolean") return value;
  if (STRICT_FAMILY.has(key)) {
    const strict = options["strict"];
    if (typeof strict === "boolean") return strict;
    return false;
  }
  if (key === "skipLibCheck" || key === "allowUnreachableCode" || key === "allowUnusedLabels") {
    return false;
  }
  return undefined;
}

export function checkTsConfigRequirements(
  tsConfigs: Record<string, unknown>,
  baseConfigs = new Map<string, unknown>(),
): { errors: string[]; review: string[] } {
  const errors: string[] = [];
  const review: string[] = [];
  for (const [file, rawOptions] of Object.entries(tsConfigs)) {
    const options = asRecord(rawOptions);
    if (options["__solutionOnly"] === true) continue;
    for (const [key, expected] of Object.entries(REQUIRED_TS_OPTIONS)) {
      const actual = effectiveTsOption(options, key);
      if (actual !== expected) {
        errors.push(
          `Opsi TypeScript ${file} ${key} harus ${String(expected)}, ditemukan ${String(actual)}`,
        );
      }
    }
    const clean = Object.fromEntries(
      Object.entries(options).filter(([key]) => !key.startsWith("__")),
    );
    const baseRaw = baseConfigs.get(file);
    const base = isRecord(baseRaw) ? baseRaw : null;
    if (base) {
      const baseClean = Object.fromEntries(
        Object.entries(base).filter(([key]) => !key.startsWith("__")),
      );
      for (const key of Object.keys(clean)) {
        if (key in REQUIRED_TS_OPTIONS) continue;
        const baseValue = baseClean[key];
        const cleanValue = clean[key];
        if (!(key in baseClean) || stringifyJson(baseValue) !== stringifyJson(cleanValue)) {
          review.push(`Opsi TypeScript di luar aturan pembanding berubah: ${file} ${key}`);
        }
      }
    }
  }
  return { errors, review };
}

export function compareToolVersions(
  manifestInput: unknown,
  lockfileInput: unknown,
  baseManifestInput: unknown,
): string[] {
  const errors: string[] = [];
  const manifest = normalizeManifest(manifestInput);
  const baseManifest = normalizeManifest(baseManifestInput);
  const devDependencies = manifest.devDependencies;
  const baseDev = baseManifest.devDependencies;
  const packages = asRecord(asRecord(lockfileInput)["packages"]);
  for (const [name, expected] of Object.entries(EXPECTED_TOOL_VERSIONS)) {
    const candidateValue = devDependencies[name];
    const baseValue = baseDev[name];
    if (candidateValue === undefined && baseValue === undefined) continue;
    if (candidateValue !== expected) {
      errors.push(`Versi alat ${name} harus ${expected}, ditemukan ${String(candidateValue)}`);
    }
    const lockEntry = packages[`node_modules/${name}`];
    if (!isRecord(lockEntry)) {
      errors.push(`Resolusi lockfile untuk alat ${name} tidak ditemukan`);
    } else if (lockEntry["version"] !== expected) {
      errors.push(
        `Resolusi lockfile ${name} harus ${expected}, ditemukan ${String(lockEntry["version"])}`,
      );
    }
  }
  return errors;
}

export function verifyPackageScripts(
  manifestInput: unknown,
  baseManifestInput: unknown,
  files?: readonly string[],
): string[] {
  const errors: string[] = [];
  const manifest = normalizeManifest(manifestInput);
  const baseManifest = normalizeManifest(baseManifestInput);
  const commandTokens = (command: string): string[] => command.split(/\s+/).filter(Boolean);
  const tokenMatches = (before: string, after: string): boolean =>
    before === after || renamedTsPath(before) === after;
  const canonicalCommand = (command: string): string =>
    commandTokens(command)
      .map((token) => renamedTsPath(token) ?? token)
      .join(" ");
  const hasFragment = (command: string, fragment: string): boolean =>
    command.includes(fragment) || command.includes(renamedTsPath(fragment) ?? fragment);
  const checkPreservedTokens = (
    label: string,
    before: string,
    after: string,
    skip: (token: string) => boolean = () => false,
  ): void => {
    const afterTokens = commandTokens(after);
    let position = 0;
    for (const token of commandTokens(before)) {
      if (skip(token)) continue;
      let found = -1;
      for (let index = position; index < afterTokens.length; index += 1) {
        const candidate = afterTokens[index];
        if (candidate !== undefined && tokenMatches(token, candidate)) {
          found = index;
          break;
        }
      }
      if (found < 0) {
        errors.push(`${label} kehilangan langkah ${token}`);
      } else {
        position = found + 1;
      }
    }
  };
  const ensure = (key: string, fragments: readonly string[]): void => {
    const hasBase = typeof baseManifest.scripts[key] === "string";
    const candidateValue = manifest.scripts[key];
    const hasCandidate = typeof candidateValue === "string";
    if (!hasBase && !hasCandidate) return;
    if (typeof candidateValue !== "string") {
      errors.push(`Skrip root ${key} dihapus`);
      return;
    }
    for (const fragment of fragments) {
      if (!hasFragment(candidateValue, fragment)) {
        errors.push(`Skrip ${key} kehilangan ${fragment}`);
      }
    }
    if (candidateValue.includes("--fix") && /(?:lint|verify|quality|ci)/.test(key)) {
      errors.push(`Skrip ${key} tidak boleh memakai --fix`);
    }
  };
  ensure("format:check", ["prettier --check"]);
  ensure("lint:python", ["--ignore-noqa"]);
  ensure("format:check:python", ["ruff format --check"]);
  const mandatory = {
    "lint:python": "node scripts/ci/python-quality.mjs ruff check --ignore-noqa",
    "format:check:python": "node scripts/ci/python-quality.mjs ruff format --check",
    "test:ci-python": "node --test scripts/test-ci-python.mjs",
    "typecheck:python": "node scripts/ci/python-quality.mjs ty check",
    "verify:comments": "node scripts/verify-comments.mjs",
    "verify:docs": "node scripts/verify-docs.mjs",
    "verify:dependencies": "python -I scripts/ci/dependencies.py",
    "audit:dependencies": "python -I scripts/ci/dependencies.py --audit",
  };
  if (
    baseManifest.scripts["typecheck:python"] ||
    files?.includes("scripts/ci/python-quality.mjs") ||
    files?.includes("scripts/ci/python-quality.ts")
  ) {
    for (const [key, command] of Object.entries(mandatory)) {
      const actual = manifest.scripts[key];
      if (typeof actual !== "string" || canonicalCommand(actual) !== canonicalCommand(command)) {
        errors.push(`Perintah wajib berubah: ${key}`);
      }
    }
  }
  ensure("lint:sql", ["scripts/ci/lint-sql.mjs"]);
  ensure("lint:docker", ["scripts/lint-dockerfiles.mjs"]);
  for (const [key, before] of Object.entries(baseManifest.scripts)) {
    if (!/^(?:lint|typecheck|test|build|verify|quality|knip)/.test(key)) continue;
    const after = manifest.scripts[key];
    if (typeof after !== "string") {
      errors.push(`Skrip root ${key} dihapus`);
      continue;
    }
    checkPreservedTokens(
      `Skrip ${key}`,
      before,
      after,
      (token) => key === "verify" && token === "build",
    );
  }
  const hasKnip =
    Object.hasOwn(manifest.devDependencies, "knip") ||
    Object.hasOwn(manifest.scripts, "knip") ||
    Object.hasOwn(manifest.scripts, "knip:strict") ||
    files?.some((file) => /(?:^|\/)knip\.json$/.test(file));
  if (hasKnip) {
    ensure("knip", [
      "--no-suppressions",
      "--max-issues 0",
      "--treat-config-hints-as-errors",
      "--treat-tag-hints-as-errors",
    ]);
    ensure("knip:strict", [
      "--strict",
      "--no-suppressions",
      "--max-issues 0",
      "--treat-config-hints-as-errors",
      "--treat-tag-hints-as-errors",
    ]);
    if (
      manifest.scripts["knip"]?.includes("--fix") ||
      manifest.scripts["knip:strict"]?.includes("--fix")
    ) {
      errors.push("Skrip Knip tidak boleh memakai --fix");
    }
  }
  const workspaceManifests = manifest.__workspaceManifests;
  const baseWorkspaceManifests = baseManifest.__workspaceManifests;
  for (const [workspace, workspaceManifest] of Object.entries(workspaceManifests)) {
    if (
      typeof workspaceManifest.scripts["lint"] === "string" &&
      !workspaceManifest.scripts["lint"].includes("--max-warnings 0")
    ) {
      errors.push(`Skrip lint ${workspace} wajib memakai --max-warnings 0`);
    }
    const baseWorkspace = baseWorkspaceManifests[workspace];
    if (!baseWorkspace) continue;
    for (const [key, before] of Object.entries(baseWorkspace.scripts)) {
      if (!/^(?:lint|typecheck|test|build|verify)/.test(key)) continue;
      const after = workspaceManifest.scripts[key];
      if (typeof after !== "string") {
        errors.push(`Skrip ${workspace} ${key} dihapus`);
        continue;
      }
      const afterTokens = commandTokens(after);
      let position = 0;
      for (const token of commandTokens(before)) {
        let found = -1;
        for (let index = position; index < afterTokens.length; index += 1) {
          const candidate = afterTokens[index];
          if (candidate !== undefined && tokenMatches(token, candidate)) {
            found = index;
            break;
          }
        }
        if (found < 0) {
          errors.push(`Skrip ${workspace} ${key} kehilangan langkah ${token}`);
        } else {
          position = found + 1;
        }
      }
    }
  }
  return errors;
}

function parseToml(contents: string): JsonRecord {
  const raw: unknown = JSON.parse(
    execFileSync(
      process.platform === "win32" ? "python" : "python3",
      [
        "-I",
        "-S",
        "-c",
        "import json,sys,tomllib; json.dump(tomllib.load(sys.stdin.buffer),sys.stdout)",
      ],
      { input: contents, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
    ),
  );
  if (!isRecord(raw)) throw new Error("TOML tidak valid");
  return raw;
}

function verifyPythonConfigs(
  files: readonly string[],
  readFile: (file: string) => string | null,
  baseFiles: Set<string>,
  readBase?: (file: string) => string | null,
): string[] {
  const errors: string[] = [];
  const ruff = "systems/ai-plane/ruff.toml";
  const ty = "scripts/ci/ty.toml";
  const project = "systems/ai-plane/pyproject.toml";
  const trusted = baseFiles.has(ty) || files.includes(ty);
  if (!trusted && !files.includes(ruff)) return errors;
  try {
    const options = parseToml(readFile(ruff) ?? "");
    const before = baseFiles.has(ruff) && readBase ? parseToml(readBase(ruff) ?? "") : {};
    const lintRaw = options["lint"];
    const lint = isRecord(lintRaw) ? lintRaw : options;
    const previousRaw = before["lint"];
    const previous = isRecord(previousRaw) ? previousRaw : before;
    if (stringifyJson(lint["select"]) !== '["ALL"]') errors.push("Ruff wajib memakai seleksi ALL");
    for (const key of [...Object.keys(options), ...Object.keys(lint)]) {
      if (/exclude|extend|force-exclude|fix|preview|respect-gitignore/.test(key))
        errors.push(`Opsi Ruff yang mengubah cakupan dilarang: ${key}`);
    }
    if (isRecord(before["lint"])) {
      const previousIgnore = isUnknownArray(previous["ignore"]) ? previous["ignore"] : [];
      const ignore = isUnknownArray(lint["ignore"]) ? lint["ignore"] : [];
      for (const rule of ignore) {
        if (!previousIgnore.includes(rule)) errors.push(`Pengecualian Ruff baru: ${String(rule)}`);
      }
      const previousIgnores = asRecord(previous["per-file-ignores"]);
      const perFileIgnores = asRecord(lint["per-file-ignores"]);
      for (const [pattern, rules] of Object.entries(perFileIgnores)) {
        const previousRules = isUnknownArray(previousIgnores[pattern])
          ? previousIgnores[pattern]
          : [];
        if (!isUnknownArray(rules)) continue;
        for (const rule of rules) {
          if (!previousRules.includes(rule))
            errors.push(`Pengecualian Ruff baru: ${pattern} ${String(rule)}`);
        }
      }
    }
    if (trusted) {
      if (
        options["target-version"] !== "py313" ||
        options["line-length"] !== 100 ||
        Object.keys(options).some(
          (name) => !["target-version", "line-length", "lint"].includes(name),
        ) ||
        Object.keys(lint).some((name) => !["select", "ignore", "per-file-ignores"].includes(name))
      )
        errors.push("Konfigurasi Ruff di luar kebijakan");
      const config = parseToml(readFile(ty) ?? "");
      const rules = asRecord(config["rules"]);
      const src = asRecord(config["src"]);
      const environment = asRecord(config["environment"]);
      if (
        rules["all"] !== "error" ||
        Object.values(rules).some((value) => value !== "error") ||
        src["respect-ignore-files"] !== false ||
        Object.keys(src).length !== 1 ||
        Object.keys(config).some((key) => !["environment", "src", "rules"].includes(key)) ||
        environment["python-version"] !== "3.13" ||
        environment["python-platform"] !== "linux" ||
        Object.keys(environment).length !== 2
      )
        errors.push("Konfigurasi ty melemahkan pemeriksaan Python");
      const pytest = nestedRecord(parseToml(readFile(project) ?? ""), [
        "tool",
        "pytest",
        "ini_options",
      ]);
      if (
        pytest["asyncio_mode"] !== "auto" ||
        pytest["asyncio_default_fixture_loop_scope"] !== "function" ||
        stringifyJson(pytest["testpaths"]) !== '["tests"]' ||
        Object.keys(pytest).some(
          (name) =>
            !["testpaths", "asyncio_mode", "asyncio_default_fixture_loop_scope"].includes(name),
        )
      )
        errors.push("Konfigurasi pytest mengubah cakupan");
      const requirements = (readFile("scripts/requirements-quality.in") ?? "").split(/\r?\n/);
      for (const name of ["ruff", "ty", "pip-audit"]) {
        const expected = EXPECTED_RUNTIME_TOOLS[name];
        if (expected === undefined || !requirements.includes(`${name}==${expected}`))
          errors.push(`Versi ${name} tidak sesuai`);
      }
      for (const file of files) {
        if (
          /(?:^|\/)(?:\.?ruff\.toml|ty\.toml|\.?pytest\.ini|pyproject\.toml)$/i.test(file) &&
          ![ruff, ty, project].includes(file)
        )
          errors.push(`Konfigurasi Python tambahan: ${file}`);
      }
    }
  } catch {
    errors.push("Konfigurasi Python hilang atau tidak valid");
  }
  return errors;
}

export function verifyToolConfigs(
  files: readonly string[],
  readFile: (file: string) => string | null,
  baseFiles: Set<string> = new Set(),
  readBase?: (file: string) => string | null,
): string[] {
  const errors: string[] = [];
  const exists = (file: string): boolean => files.includes(file);
  if (!exists("systems/ai-plane/ruff.toml")) {
    if (baseFiles.has("systems/ai-plane/ruff.toml")) {
      errors.push("Konfigurasi Ruff dihapus");
    }
  }
  errors.push(...verifyPythonConfigs(files, readFile, baseFiles, readBase));
  if (!exists(".sqlfluff")) {
    if (baseFiles.has(".sqlfluff")) errors.push("Konfigurasi SQLFluff dihapus");
  } else {
    const content = readFile(".sqlfluff") ?? "";
    const rulesLine = content.match(/^\s*rules\s*=\s*(.+)$/m);
    if (!rulesLine || (rulesLine[1] ?? "").trim().toLowerCase() !== "all") {
      errors.push("SQLFluff wajib menjalankan seluruh aturan yang berlaku (rules = all)");
    }
  }
  if (!exists(".hadolint.yaml")) {
    if (baseFiles.has(".hadolint.yaml")) errors.push("Konfigurasi Hadolint dihapus");
  } else {
    const content = readFile(".hadolint.yaml") ?? "";
    if (!/failure-threshold:\s*style/.test(content)) {
      errors.push("Hadolint wajib memakai failure-threshold style");
    }
  }
  const sqlScript = ["scripts/ci/lint-sql.mjs", "scripts/ci/lint-sql.ts"].find((file) =>
    exists(file),
  );
  if (sqlScript) {
    const content = readFile(sqlScript) ?? "";
    if (!content.includes("--disable-noqa")) errors.push("SQLFluff wajib menolak noqa");
  } else if (
    ["scripts/ci/lint-sql.mjs", "scripts/ci/lint-sql.ts"].some((file) => baseFiles.has(file))
  ) {
    errors.push("Pemeriksa SQL dihapus");
  }
  const dockerScript = ["scripts/lint-dockerfiles.mjs", "scripts/lint-dockerfiles.ts"].find(
    (file) => exists(file),
  );
  if (dockerScript) {
    const content = readFile(dockerScript) ?? "";
    for (const fragment of ["--disable-ignore-pragma", "--failure-threshold", '"style"']) {
      if (!content.includes(fragment)) {
        errors.push(`scripts/lint-dockerfiles.mjs kehilangan ${fragment}`);
      }
    }
  } else if (
    ["scripts/lint-dockerfiles.mjs", "scripts/lint-dockerfiles.ts"].some((file) =>
      baseFiles.has(file),
    )
  ) {
    errors.push("Pemeriksa Dockerfile dihapus");
  }
  return errors;
}

export function verifyKnipConfig(
  files: readonly string[],
  manifestInput: unknown,
  readFile: (file: string) => string | null,
  baseConfigInput: unknown = null,
): { errors: string[]; config: JsonRecord | null } {
  const errors: string[] = [];
  const manifest = normalizeManifest(manifestInput);
  const baseConfig = isRecord(baseConfigInput) ? baseConfigInput : null;
  const hasKnip =
    Object.hasOwn(manifest.devDependencies, "knip") ||
    Object.hasOwn(manifest.scripts, "knip") ||
    Object.hasOwn(manifest.scripts, "knip:strict");
  const configFile = files.find((file) => /(?:^|\/)knip\.json$/.test(file));
  if (!configFile) {
    if (hasKnip || baseConfig) errors.push("Konfigurasi Knip tidak ditemukan");
    return { errors, config: null };
  }
  let config: JsonRecord;
  try {
    const parsed = parseJsonc(readFile(configFile) ?? "");
    if (!isRecord(parsed)) throw new Error();
    config = parsed;
  } catch {
    errors.push("Konfigurasi Knip tidak valid");
    return { errors, config: null };
  }
  const workspacesRaw = config["workspaces"];
  const baseWorkspaces =
    baseConfig && isRecord(baseConfig["workspaces"]) ? baseConfig["workspaces"] : null;
  if (!isRecord(workspacesRaw)) {
    errors.push("Knip wajib mengonfigurasi workspaces");
  } else {
    const workspaces = workspacesRaw;
    const required = [".", ...manifest.workspaces];
    for (const key of required) {
      const exists =
        Object.hasOwn(workspaces, key) ||
        (key === "." && (Object.hasOwn(workspaces, "") || Object.hasOwn(workspaces, "root")));
      if (!exists) errors.push(`Knip tidak mencakup workspace ${key}`);
    }
    if (baseWorkspaces) {
      for (const key of Object.keys(baseWorkspaces)) {
        if (!Object.hasOwn(workspaces, key)) {
          errors.push(`Workspace Knip dihapus: ${key}`);
        }
      }
    }
    for (const [key, value] of Object.entries(workspaces)) {
      if (!isRecord(value)) continue;
      const ignore = value["ignore"];
      if (isUnknownArray(ignore)) {
        const broad = ignore.filter(
          (pattern) => typeof pattern === "string" && /^\*\*?(\/\*\*?)?$/.test(pattern),
        );
        if (broad.length > 0) errors.push(`Knip ignore terlalu luas pada ${key}`);
      }
      const ignoreDependencies = value["ignoreDependencies"];
      if (isUnknownArray(ignoreDependencies)) {
        const baseEntry =
          baseWorkspaces && isRecord(baseWorkspaces[key]) ? baseWorkspaces[key] : null;
        const baseIgnoreDependencies: unknown[] =
          baseEntry && isUnknownArray(baseEntry["ignoreDependencies"])
            ? baseEntry["ignoreDependencies"]
            : [];
        if (ignoreDependencies.length > baseIgnoreDependencies.length) {
          errors.push(`Knip menambah ignoreDependencies pada ${key}`);
        }
      }
    }
  }
  const ignore = config["ignore"];
  if (isUnknownArray(ignore)) {
    const broad = ignore.filter((pattern) => /^\*\*?(\/\*\*?)?$/.test(String(pattern)));
    if (broad.length > 0) errors.push("Knip ignore global terlalu luas");
  }
  if (config["ignoreIssues"] || config["suppressions"]) {
    errors.push("Knip tidak boleh memakai suppress atau ignoreIssues");
  }
  return { errors, config };
}

const SEVERITY: Readonly<Record<string, number>> = {
  off: 0,
  warn: 1,
  error: 2,
  "0": 0,
  "1": 1,
  "2": 2,
};

export function extractExplicitRules(text: string): Map<string, number> {
  const rules = new Map<string, number>();
  const pattern =
    /["']?([@a-zA-Z0-9_/-]+)["']?\s*:\s*(?:"(off|warn|error)"|'(off|warn|error)'|([012]))(?=\s*[,}\]])/g;
  for (const match of text.matchAll(pattern)) {
    const name = match[1];
    const raw = match[2] ?? match[3] ?? match[4];
    if (name === undefined || raw === undefined) continue;
    if (!(name in SEVERITY)) {
      const severity = SEVERITY[raw];
      if (severity !== undefined) rules.set(name, severity);
    }
  }
  return rules;
}

export function compareEslintSourceStatic(
  baseText: string,
  candidateText: string,
  label: string,
  approved: boolean,
): { errors: string[]; review: string[] } {
  const errors: string[] = [];
  const review: string[] = [];
  const baseRules = extractExplicitRules(baseText);
  const candidateRules = extractExplicitRules(candidateText);
  for (const [rule, before] of baseRules.entries()) {
    if (!candidateRules.has(rule)) {
      if (before > 0) errors.push(`Aturan ESLint dihapus: ${label} ${rule}`);
      continue;
    }
    const after = candidateRules.get(rule);
    if (after === undefined) continue;
    if (after < before) {
      errors.push(
        `Severity ESLint diturunkan: ${label} ${rule} (${String(before)} -> ${String(after)})`,
      );
    } else if (after > before && !approved) {
      review.push(`Aturan ESLint diubah: ${label} ${rule}`);
    }
  }
  for (const rule of MANDATORY_ESLINT_RULES) {
    const severity = candidateRules.get(rule);
    if (severity !== undefined && severity < 2) {
      errors.push(`Aturan wajib ESLint tidak error: ${label} ${rule}`);
    }
  }
  if (
    /\bnoInlineConfig\s*:\s*true\b/.test(baseText) &&
    !/\bnoInlineConfig\s*:\s*true\b/.test(candidateText)
  ) {
    errors.push(`noInlineConfig dihapus: ${label}`);
  }
  if (
    baseText.includes("allowWithDecorator") &&
    !candidateText.includes("require-nest-module-decorator")
  ) {
    errors.push(`Pemeriksaan dekorator modul NestJS hilang: ${label}`);
  }
  return { errors, review };
}

export function verifyWorkflowSafety(workflows: Record<string, string>): string[] {
  const errors: string[] = [];
  const hasInput = (content: string, input: string): boolean =>
    content.split(/\r?\n/).some((line) => {
      const trimmed = line.trim();
      return line.startsWith("      ") && !line.startsWith("       ") && trimmed === input + ":";
    });
  const pr = workflows[".github/workflows/pr.yml"];
  if (
    pr &&
    (!pr.includes("uses: ./.github/workflows/security.yml") ||
      !/verify-required-jobs\.(?:mjs|ts) --require-security/.test(pr) ||
      !/^ {6}- security\r?$/m.test(pr))
  )
    errors.push("Pemeriksaan keamanan wajib pada PR");
  if (
    pr &&
    !/^ {2}pull_request:\s*\r?\n {4}branches:\s*\r?\n {6}- staging\s*\r?\n {6}- main\s*$/m.test(pr)
  ) {
    errors.push("PR validation wajib menargetkan staging dan main untuk pemasangan");
  }
  const fast = workflows[".github/workflows/fast.yml"];
  if (fast && !/^ {4}branches-ignore:\s*\r?\n {6}- main\s*\r?\n {6}- staging\s*$/m.test(fast)) {
    errors.push("Fast feedback wajib mengecualikan push ke main dan staging");
  }
  const security = workflows[".github/workflows/security.yml"];
  if (security) {
    if (
      !/^ {6}candidate_sha:\s*\r?\n {8}description:[^\n]+\r?\n {8}required: true\s*$/m.test(
        security,
      )
    ) {
      errors.push("Security wajib menerima input candidate_sha");
    }
    if (
      !/CANDIDATE_REVISION:\s*\$\{\{\s*inputs\.candidate_sha\s*\}\}/.test(security) ||
      !/ref:\s*\$\{\{\s*env\.CANDIDATE_REVISION\s*\}\}/.test(security) ||
      /ref:\s*\$\{\{\s*inputs\.candidate_sha\s*\}\}/.test(security)
    ) {
      errors.push("Checkout Security wajib memakai candidate_sha melalui CANDIDATE_REVISION");
    }
  }
  const hasTopLevelKey = (content: string, key: string): boolean =>
    content.split(/\r?\n/).some((line) => line.trimEnd() === `  ${key}:`);
  const jobBlock = (content: string, jobId: string): string | null => {
    const lines = content.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trimEnd() === `  ${jobId}:`);
    if (start < 0) return null;
    const block: string[] = [lines[start] ?? ""];
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) break;
      block.push(line);
    }
    return block.join("\n");
  };
  const fullValidation = workflows[".github/workflows/full-validation.yml"];
  if (fullValidation) {
    if (!/^on:\s*\r?\n {2}workflow_call:\s*$/m.test(fullValidation)) {
      errors.push("Full validation wajib dipicu workflow_call");
    }
    for (const trigger of [
      "workflow_dispatch",
      "push",
      "schedule",
      "pull_request",
      "pull_request_target",
    ]) {
      if (hasTopLevelKey(fullValidation, trigger)) {
        errors.push(`Full validation tidak boleh dipicu ${trigger}`);
      }
    }
    for (const input of ["candidate_sha", "expected_main_sha", "correlation_id"]) {
      if (!hasInput(fullValidation, input)) {
        errors.push(`Input workflow_call full validation wajib tersedia: ${input}`);
      }
    }
    if (
      !/CANDIDATE_REVISION:\s*\$\{\{\s*inputs\.candidate_sha\s*\}\}/.test(fullValidation) ||
      !/ref:\s*\$\{\{\s*env\.CANDIDATE_REVISION\s*\}\}/.test(fullValidation) ||
      /ref:\s*\$\{\{\s*inputs\.candidate_sha\s*\}\}/.test(fullValidation)
    ) {
      errors.push("Full validation wajib checkout candidate_sha melalui CANDIDATE_REVISION");
    }
    if (
      !fullValidation.includes("uses: ./.github/workflows/security.yml") ||
      !/candidate_sha:\s*\$\{\{\s*inputs\.candidate_sha\s*\}\}/.test(fullValidation)
    ) {
      errors.push("Full validation wajib meneruskan candidate_sha ke security");
    }
    if (!fullValidation.includes('test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"')) {
      errors.push("Full validation wajib memvalidasi HEAD kandidat setelah checkout");
    }
    const checkouts = fullValidation.match(/uses: actions\/checkout@[0-9a-f]{40}/g) ?? [];
    const allCheckouts = fullValidation.match(/uses: actions\/checkout@/g) ?? [];
    if (checkouts.length !== allCheckouts.length || allCheckouts.length === 0) {
      errors.push("Semua checkout full validation wajib dipatok ke SHA penuh");
    }
    const candidateCheckouts =
      fullValidation.match(/ref:\s*\$\{\{\s*env\.CANDIDATE_REVISION\s*\}\}/g) ?? [];
    const trustedCheckouts = fullValidation.match(/ref:\s*\$\{\{\s*github\.sha\s*\}\}/g) ?? [];
    if (candidateCheckouts.length + trustedCheckouts.length !== allCheckouts.length) {
      errors.push("Setiap checkout full validation wajib berupa kandidat S atau trusted M");
    }
    if (
      (fullValidation.match(/Validasi checkout kandidat/g) ?? []).length !==
      candidateCheckouts.length
    ) {
      errors.push("Setiap checkout kandidat wajib memvalidasi HEAD == S");
    }
    if (
      (fullValidation.match(/Validasi checkout trusted M/g) ?? []).length !==
      trustedCheckouts.length
    ) {
      errors.push("Setiap checkout trusted wajib memvalidasi HEAD == M");
    }
    for (const jobId of ["prepare", "release-validation"]) {
      const block = jobBlock(fullValidation, jobId);
      if (
        !block ||
        !/ref:\s*\$\{\{\s*github\.sha\s*\}\}/.test(block) ||
        !block.includes("Validasi checkout trusted M") ||
        /ref:\s*\$\{\{\s*(?:env\.CANDIDATE_REVISION|inputs\.candidate_sha)/.test(block) ||
        block.includes('test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"')
      ) {
        errors.push(
          `Job ${jobId} full validation wajib checkout dan memvalidasi kode tepercaya dari M`,
        );
      }
    }
    const release = jobBlock(fullValidation, "release-validation");
    if (
      !release ||
      !release.includes("verify-required-jobs.ts --mode main --require-security --expected-jobs") ||
      !release.includes("required-validation-jobs.json")
    ) {
      errors.push("release-validation wajib memeriksa inventaris wajib dari kode M");
    }
    if (
      /scripts\/ci\/(?:build-image|inspect-image)\.ts|--postgres-image|trivy-policy\.ts[^\n]*--image/.test(
        fullValidation,
      )
    ) {
      errors.push("Build, inspeksi, Trivy image, dan integrasi database wajib di job privat");
    }
  }
  const nightly = workflows[".github/workflows/nightly.yml"];
  if (nightly) {
    if (!/cron:\s*"17 18 \* \* \*"/.test(nightly)) {
      errors.push("Nightly wajib memakai jadwal 17 18 UTC");
    }
    if (!/^ {2}workflow_dispatch:\s*$/m.test(nightly)) {
      errors.push("Nightly wajib menerima workflow_dispatch manual");
    }
    if (
      !/group:\s*nightly-ephemeral-staging/.test(nightly) ||
      !/cancel-in-progress:\s*false/.test(nightly)
    ) {
      errors.push("Nightly wajib memakai satu grup concurrency tanpa cancel");
    }
    for (const reusable of [
      ".github/workflows/full-validation.yml",
      ".github/workflows/ephemeral-staging.yml",
      ".github/workflows/promote.yml",
    ]) {
      if (!nightly.includes(`uses: ./${reusable}`)) {
        errors.push(`Nightly wajib memanggil ${reusable} melalui workflow_call`);
      }
    }
    if (!nightly.includes("needs.full_validation.result == 'success'")) {
      errors.push("Nightly wajib merangkai full validation dengan needs");
    }
    if (!nightly.includes("needs.ephemeral_staging.result == 'success'")) {
      errors.push("Nightly wajib merangkai ephemeral staging dengan needs");
    }
    if (
      /dispatch-public|await_public|public_workflow_run_id|public_run_attempt|private_run_id|private_run_attempt|dispatch_public/.test(
        nightly,
      )
    ) {
      errors.push("Nightly tidak boleh memakai kontrak dispatch dua run");
    }
    if (/gemastik-infra/.test(nightly)) {
      errors.push("Nightly tidak boleh merujuk repo infra terpisah");
    }
  }
  for (const [file, content] of Object.entries(workflows)) {
    if (
      /\.github\/workflows\/(?:full-validation|nightly|ephemeral-staging|promote)\.yml$/.test(file)
    ) {
      if (
        /public_workflow_run_id|public_run_attempt|private_run_id|private_run_attempt|publicWorkflowRunId|publicRunAttempt|privateRunId/.test(
          content,
        )
      ) {
        errors.push(`Kontrak dua run lama dilarang: ${file}`);
      }
      if (/secrets:\s*inherit/.test(content)) {
        errors.push(`Secrets wajib dideklarasikan eksplisit tanpa inherit: ${file}`);
      }
      if (/gemastik-infra/.test(content)) {
        errors.push(`Referensi repo lama dilarang: ${file}`);
      }
      if (
        !content.includes("github.ref == 'refs/heads/main'") ||
        !content.includes("github.ref_protected == true") ||
        !content.includes("github.workflow_ref") ||
        !content.includes("github.event_name == 'schedule'") ||
        !content.includes("github.event_name == 'workflow_dispatch'") ||
        !content.includes("github.sha") ||
        !/validate-inputs\.(?:mjs|ts)/.test(content)
      ) {
        errors.push(`Konteks workflow tepercaya wajib divalidasi fail-closed: ${file}`);
      }
      for (const line of content.split(/\r?\n/)) {
        const match = line.match(/^\s*uses:\s+([^#\s]+)/);
        if (!match) continue;
        const action = match[1] ?? "";
        if (action.startsWith("./")) continue;
        if (!/^[^@\s]+@[0-9a-f]{40}$/.test(action)) {
          errors.push(`Action wajib dipatok ke SHA penuh di ${file}: ${action}`);
        }
      }
    }
  }
  for (const file of [".github/workflows/ephemeral-staging.yml", ".github/workflows/promote.yml"]) {
    const content = workflows[file];
    if (!content) continue;
    if (!/^on:\s*\r?\n {2}workflow_call:\s*$/m.test(content)) {
      errors.push(`Workflow ${file} wajib hanya workflow_call`);
    }
    for (const trigger of [
      "schedule",
      "workflow_dispatch",
      "push",
      "pull_request",
      "pull_request_target",
    ]) {
      if (hasTopLevelKey(content, trigger)) {
        errors.push(`Workflow ${file} tidak boleh memiliki pemicu ${trigger}`);
      }
    }
    const checkouts = content.match(/uses: actions\/checkout@/g) ?? [];
    const trusted = content.match(/ref:\s*\$\{\{\s*github\.sha\s*\}\}/g) ?? [];
    if (checkouts.length === 0 || trusted.length !== checkouts.length) {
      errors.push(`Workflow ${file} wajib checkout M untuk semua job berhak istimewa`);
    }
    if (
      (content.match(/Validasi checkout trusted M/g) ?? []).length !== checkouts.length ||
      content.includes("env.CANDIDATE_REVISION")
    ) {
      errors.push(`Workflow ${file} wajib memvalidasi checkout trusted M tanpa kode kandidat`);
    }
  }
  const trusted = workflows[".github/workflows/trusted-quality.yml"];
  if (trusted) {
    if (
      !trusted.includes("TRUSTED_SHA: ${{ github.sha }}") ||
      !trusted.includes("ref: ${{ github.sha }}")
    ) {
      errors.push("Trusted quality wajib menjalankan verifier dari main");
    }
    if (trusted.split('.base.ref == "staging"').length - 1 < 2) {
      errors.push("Trusted quality wajib memvalidasi base PR staging melalui API");
    }
    if (!trusted.includes(".base.sha == $base") || !trusted.includes(".head.sha == $candidate")) {
      errors.push("Trusted quality wajib memvalidasi pasangan SHA PR");
    }
    const reread = trusted.indexOf('fresh_json="$(gh api "repos/$REPOSITORY/pulls/$PR_NUMBER")"');
    const status = trusted.indexOf('--method POST "repos/$REPOSITORY/statuses/$CANDIDATE"');
    if (reread < 0 || status < 0 || reread > status) {
      errors.push("Trusted quality wajib membaca ulang pasangan SHA sebelum mengirim status");
    }
  }
  for (const [file, content] of Object.entries(workflows)) {
    if (
      /^\.github\/workflows\/full-validation\.yml$/.test(file) &&
      !/^ {8}run: node scripts\/ci\/strict\.(?:mjs|ts) node scripts\/ci\/run-check\.(?:mjs|ts) --check policy\r?\n {6}- name: [^\n]+\n {8}if: \$\{\{ !cancelled\(\) \}\}\r?\n {8}run: node scripts\/ci\/strict\.(?:mjs|ts) npm run audit:dependencies\r?$/m.test(
        content,
      )
    )
      errors.push(`Audit dependensi wajib sesudah pemeriksaan kebijakan: ${file}`);
    if (/^\.github\/workflows\/(?:fast|pr|full-validation)\.yml$/.test(file)) {
      for (const line of content.split(/\r?\n/)) {
        if (
          /(?:npm ci |npm run |python -m pip install |node scripts\/ci\/run-)/.test(line) &&
          (!/scripts\/ci\/strict\.(?:mjs|ts) /.test(line) ||
            /--legacy-peer-deps|--silent|--quiet|--loglevel|--no-warnings|\|\|/.test(line))
        )
          errors.push("Perintah wajib menolak peringatan di " + file);
      }
    }
    if (
      file === ".github/workflows/fast.yml" &&
      !/^ {6}- run: node scripts\/ci\/strict\.(?:mjs|ts) node scripts\/ci\/python-quality\.(?:mjs|ts) ty check\r?$/m.test(
        content,
      )
    )
      errors.push("Typecheck Python wajib di fast CI");
    if (/continue-on-error:\s*true/.test(content)) {
      errors.push(`continue-on-error dilarang: ${file}`);
    }
    if (/\bknip\b[^\n]*--fix/.test(content)) {
      errors.push(`Knip --fix dilarang di CI: ${file}`);
    }
    if (/eslint[^\n]*--fix/.test(content) || /prettier[^\n]*--write/.test(content)) {
      errors.push(`Mode penulisan otomatis dilarang di CI: ${file}`);
    }
  }
  return errors;
}
