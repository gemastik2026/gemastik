import path from "node:path";
import { execFileSync } from "node:child_process";

function renamedTsPath(value) {
  if (/\.mjs$/i.test(value)) return value.replace(/\.mjs$/i, ".ts");
  if (/(?:^|\/)eslint\.config\.[cm]?js$/i.test(value)) {
    return value.replace(/\.[cm]?js$/i, ".ts");
  }
  return null;
}

export function isEslintConfigFile(file) {
  return /(?:^|\/)eslint\.config\.[cm]?[jt]s$/i.test(file);
}

export function resolveCandidateFile(file, candidateFiles) {
  const candidates = candidateFiles instanceof Set ? candidateFiles : new Set(candidateFiles);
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
};

export const EXPECTED_RUNTIME_TOOLS = {
  ruff: "0.14.0",
  ty: "1.5.0",
  "pip-audit": "2.10.1",
  sqlfluff: "4.6.0",
  hadolint: "2.16.1",
  node: "22",
  npm: "10",
};

export const REQUIRED_TS_OPTIONS = {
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

export function stripJsonComments(text) {
  let result = "";
  let inString = false;
  let quote = "";
  let escaped = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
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

export function parseJsonc(text) {
  return JSON.parse(stripJsonComments(text).replace(/^\uFEFF/, ""));
}

export function resolveTsConfigOptions(file, readFile, seen = new Set()) {
  if (seen.has(file)) return {};
  seen.add(file);
  const text = readFile(file);
  if (text === null || text === undefined) return {};
  let parsed;
  try {
    parsed = parseJsonc(text);
  } catch {
    return {};
  }
  let options = {};
  const parents = Array.isArray(parsed.extends)
    ? parsed.extends
    : parsed.extends
      ? [parsed.extends]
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
  options = { ...options, ...(parsed.compilerOptions ?? {}) };
  const hasReferences = Array.isArray(parsed.references) && parsed.references.length > 0;
  const hasInputs =
    Array.isArray(parsed.files) && parsed.files.length > 0
      ? true
      : Array.isArray(parsed.include) && parsed.include.length > 0
        ? true
        : !hasReferences && parsed.files === undefined && parsed.include === undefined;
  return { ...options, __solutionOnly: hasReferences && !hasInputs };
}

export function effectiveTsOption(options, key) {
  if (key in options && typeof options[key] === "boolean") return options[key];
  if (STRICT_FAMILY.has(key)) {
    if (typeof options.strict === "boolean") return options.strict;
    return false;
  }
  if (key === "skipLibCheck" || key === "allowUnreachableCode" || key === "allowUnusedLabels") {
    return false;
  }
  return undefined;
}

export function checkTsConfigRequirements(tsConfigs, baseConfigs = new Map()) {
  const errors = [];
  const review = [];
  for (const [file, rawOptions] of Object.entries(tsConfigs)) {
    const options = rawOptions;
    if (options.__solutionOnly) continue;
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
    const base = baseConfigs.get(file);
    if (base) {
      const baseClean = Object.fromEntries(
        Object.entries(base).filter(([key]) => !key.startsWith("__")),
      );
      for (const key of Object.keys(clean)) {
        if (key in REQUIRED_TS_OPTIONS) continue;
        const baseValue = baseClean[key];
        const cleanValue = clean[key];
        if (!(key in baseClean) || JSON.stringify(baseValue) !== JSON.stringify(cleanValue)) {
          review.push(`Opsi TypeScript di luar aturan pembanding berubah: ${file} ${key}`);
        }
      }
    }
  }
  return { errors, review };
}

export function compareToolVersions(manifest, lockfile, baseManifest) {
  const errors = [];
  const devDependencies = manifest?.devDependencies ?? {};
  const baseDev = baseManifest?.devDependencies ?? {};
  for (const [name, expected] of Object.entries(EXPECTED_TOOL_VERSIONS)) {
    const candidateValue = devDependencies[name];
    const baseValue = baseDev[name];
    if (candidateValue === undefined && baseValue === undefined) continue;
    if (candidateValue !== expected) {
      errors.push(`Versi alat ${name} harus ${expected}, ditemukan ${String(candidateValue)}`);
    }
    const packages = lockfile?.packages ?? {};
    const lockEntry = packages[`node_modules/${name}`];
    if (!lockEntry) {
      errors.push(`Resolusi lockfile untuk alat ${name} tidak ditemukan`);
    } else if (lockEntry.version !== expected) {
      errors.push(
        `Resolusi lockfile ${name} harus ${expected}, ditemukan ${String(lockEntry.version)}`,
      );
    }
  }
  return errors;
}

export function verifyPackageScripts(manifest, baseManifest, files) {
  const errors = [];
  const commandTokens = (command) => command.split(/\s+/).filter(Boolean);
  const tokenMatches = (before, after) => before === after || renamedTsPath(before) === after;
  const canonicalCommand = (command) =>
    commandTokens(command)
      .map((token) => renamedTsPath(token) ?? token)
      .join(" ");
  const hasFragment = (command, fragment) =>
    command.includes(fragment) || command.includes(renamedTsPath(fragment) ?? fragment);
  const checkPreservedTokens = (label, before, after, skip = () => false) => {
    const afterTokens = commandTokens(after);
    let position = 0;
    for (const token of commandTokens(before)) {
      if (skip(token)) continue;
      let found = -1;
      for (let index = position; index < afterTokens.length; index += 1) {
        if (tokenMatches(token, afterTokens[index])) {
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
  const ensure = (key, fragments) => {
    const hasBase = typeof baseManifest?.scripts?.[key] === "string";
    const hasCandidate = typeof manifest?.scripts?.[key] === "string";
    if (!hasBase && !hasCandidate) return;
    const value = manifest?.scripts?.[key];
    if (typeof value !== "string") {
      errors.push(`Skrip root ${key} dihapus`);
      return;
    }
    for (const fragment of fragments) {
      if (!hasFragment(value, fragment)) {
        errors.push(`Skrip ${key} kehilangan ${fragment}`);
      }
    }
    if (value.includes("--fix") && /(?:lint|verify|quality|ci)/.test(key)) {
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
    baseManifest?.scripts?.["typecheck:python"] ||
    files?.includes("scripts/ci/python-quality.mjs") ||
    files?.includes("scripts/ci/python-quality.ts")
  ) {
    for (const [key, command] of Object.entries(mandatory)) {
      const actual = manifest?.scripts?.[key];
      if (typeof actual !== "string" || canonicalCommand(actual) !== canonicalCommand(command)) {
        errors.push(`Perintah wajib berubah: ${key}`);
      }
    }
  }
  ensure("lint:sql", ["scripts/ci/lint-sql.mjs"]);
  ensure("lint:docker", ["scripts/lint-dockerfiles.mjs"]);
  for (const [key, before] of Object.entries(baseManifest?.scripts ?? {})) {
    if (typeof before !== "string") continue;
    if (!/^(?:lint|typecheck|test|build|verify|quality|knip)/.test(key)) continue;
    const after = manifest?.scripts?.[key];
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
    Object.hasOwn(manifest?.devDependencies ?? {}, "knip") ||
    Object.hasOwn(manifest?.scripts ?? {}, "knip") ||
    Object.hasOwn(manifest?.scripts ?? {}, "knip:strict") ||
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
      manifest?.scripts?.knip?.includes("--fix") ||
      manifest?.scripts?.["knip:strict"]?.includes("--fix")
    ) {
      errors.push("Skrip Knip tidak boleh memakai --fix");
    }
  }
  const workspaceManifests = manifest?.__workspaceManifests ?? {};
  const baseWorkspaceManifests = baseManifest?.__workspaceManifests ?? {};
  for (const [workspace, workspaceManifest] of Object.entries(workspaceManifests)) {
    if (
      typeof workspaceManifest.scripts?.lint === "string" &&
      !workspaceManifest.scripts.lint.includes("--max-warnings 0")
    ) {
      errors.push(`Skrip lint ${workspace} wajib memakai --max-warnings 0`);
    }
    const baseWorkspace = baseWorkspaceManifests[workspace];
    if (!baseWorkspace) continue;
    for (const [key, before] of Object.entries(baseWorkspace.scripts ?? {})) {
      if (typeof before !== "string") continue;
      if (!/^(?:lint|typecheck|test|build|verify)/.test(key)) continue;
      const after = workspaceManifest.scripts?.[key];
      if (typeof after !== "string") {
        errors.push(`Skrip ${workspace} ${key} dihapus`);
        continue;
      }
      const afterTokens = commandTokens(after);
      let position = 0;
      for (const token of commandTokens(before)) {
        let found = -1;
        for (let index = position; index < afterTokens.length; index += 1) {
          if (tokenMatches(token, afterTokens[index])) {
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

function parseToml(contents) {
  return JSON.parse(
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
}

function verifyPythonConfigs(files, readFile, baseFiles, readBase) {
  const errors = [];
  const ruff = "systems/ai-plane/ruff.toml";
  const ty = "scripts/ci/ty.toml";
  const project = "systems/ai-plane/pyproject.toml";
  const trusted = baseFiles.has(ty) || files.includes(ty);
  if (!trusted && !files.includes(ruff)) return errors;
  try {
    const options = parseToml(readFile(ruff));
    const before = baseFiles.has(ruff) && readBase ? parseToml(readBase(ruff)) : {};
    const lint = options.lint ?? options;
    const previous = before.lint ?? before;
    if (JSON.stringify(lint.select) !== '["ALL"]') errors.push("Ruff wajib memakai seleksi ALL");
    for (const key of [...Object.keys(options), ...Object.keys(lint)]) {
      if (/exclude|extend|force-exclude|fix|preview|respect-gitignore/.test(key))
        errors.push(`Opsi Ruff yang mengubah cakupan dilarang: ${key}`);
    }
    if (before.lint) {
      for (const rule of lint.ignore ?? []) {
        if (!previous.ignore?.includes(rule)) errors.push(`Pengecualian Ruff baru: ${rule}`);
      }
      for (const [pattern, rules] of Object.entries(lint["per-file-ignores"] ?? {})) {
        for (const rule of rules) {
          if (!previous["per-file-ignores"]?.[pattern]?.includes(rule))
            errors.push(`Pengecualian Ruff baru: ${pattern} ${rule}`);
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
      const config = parseToml(readFile(ty));
      if (
        config.rules?.all !== "error" ||
        Object.values(config.rules).some((value) => value !== "error") ||
        config.src?.["respect-ignore-files"] !== false ||
        Object.keys(config.src).length !== 1 ||
        Object.keys(config).some((key) => !["environment", "src", "rules"].includes(key)) ||
        config.environment?.["python-version"] !== "3.13" ||
        config.environment?.["python-platform"] !== "linux" ||
        Object.keys(config.environment).length !== 2
      )
        errors.push("Konfigurasi ty melemahkan pemeriksaan Python");
      const pytest = parseToml(readFile(project)).tool?.pytest?.ini_options;
      if (
        pytest?.asyncio_mode !== "auto" ||
        pytest?.asyncio_default_fixture_loop_scope !== "function" ||
        JSON.stringify(pytest?.testpaths) !== '["tests"]' ||
        Object.keys(pytest).some(
          (name) =>
            !["testpaths", "asyncio_mode", "asyncio_default_fixture_loop_scope"].includes(name),
        )
      )
        errors.push("Konfigurasi pytest mengubah cakupan");
      const requirements = readFile("scripts/requirements-quality.in").split(/\r?\n/);
      for (const name of ["ruff", "ty", "pip-audit"]) {
        if (!requirements.includes(`${name}==${EXPECTED_RUNTIME_TOOLS[name]}`))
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

export function verifyToolConfigs(files, readFile, baseFiles = new Set(), readBase) {
  const errors = [];
  const exists = (file) => files.includes(file);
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
    if (!rulesLine || rulesLine[1].trim().toLowerCase() !== "all") {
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

export function verifyKnipConfig(files, manifest, readFile, baseConfig = null) {
  const errors = [];
  const hasKnip =
    Object.hasOwn(manifest?.devDependencies ?? {}, "knip") ||
    Object.hasOwn(manifest?.scripts ?? {}, "knip") ||
    Object.hasOwn(manifest?.scripts ?? {}, "knip:strict");
  const configFile = files.find((file) => /(?:^|\/)knip\.json$/.test(file));
  if (!configFile) {
    if (hasKnip || baseConfig) errors.push("Konfigurasi Knip tidak ditemukan");
    return { errors, config: null };
  }
  let config;
  try {
    config = parseJsonc(readFile(configFile) ?? "");
  } catch {
    errors.push("Konfigurasi Knip tidak valid");
    return { errors, config: null };
  }
  const workspaces = config.workspaces;
  if (!workspaces || typeof workspaces !== "object" || Array.isArray(workspaces)) {
    errors.push("Knip wajib mengonfigurasi workspaces");
  } else {
    const required = [".", ...(manifest?.workspaces ?? [])];
    for (const key of required) {
      const exists =
        Object.hasOwn(workspaces, key) ||
        (key === "." && (Object.hasOwn(workspaces, "") || Object.hasOwn(workspaces, "root")));
      if (!exists) errors.push(`Knip tidak mencakup workspace ${key}`);
    }
    if (baseConfig?.workspaces && typeof baseConfig.workspaces === "object") {
      for (const key of Object.keys(baseConfig.workspaces)) {
        if (!Object.hasOwn(workspaces, key)) {
          errors.push(`Workspace Knip dihapus: ${key}`);
        }
      }
    }
    for (const [key, value] of Object.entries(workspaces)) {
      if (!value || typeof value !== "object") continue;
      if (Array.isArray(value.ignore)) {
        const broad = value.ignore.filter(
          (pattern) => typeof pattern === "string" && /^\*\*?(\/\*\*?)?$/.test(pattern),
        );
        if (broad.length > 0) errors.push(`Knip ignore terlalu luas pada ${key}`);
      }
      if (Array.isArray(value.ignoreDependencies)) {
        if (
          value.ignoreDependencies.length >
          (baseConfig?.workspaces?.[key]?.ignoreDependencies?.length ?? 0)
        ) {
          errors.push(`Knip menambah ignoreDependencies pada ${key}`);
        }
      }
    }
  }
  if (config.ignore && Array.isArray(config.ignore)) {
    const broad = config.ignore.filter((pattern) => /^\*\*?(\/\*\*?)?$/.test(String(pattern)));
    if (broad.length > 0) errors.push("Knip ignore global terlalu luas");
  }
  if (config.ignoreIssues || config.suppressions) {
    errors.push("Knip tidak boleh memakai suppress atau ignoreIssues");
  }
  return { errors, config };
}

const SEVERITY = { off: 0, warn: 1, error: 2, 0: 0, 1: 1, 2: 2 };

export function extractExplicitRules(text) {
  const rules = new Map();
  const pattern =
    /["']?([@a-zA-Z0-9_/-]+)["']?\s*:\s*(?:"(off|warn|error)"|'(off|warn|error)'|([012]))(?=\s*[,}\]])/g;
  for (const match of text.matchAll(pattern)) {
    const name = match[1];
    const raw = match[2] ?? match[3] ?? match[4];
    if (!(name in SEVERITY)) {
      rules.set(name, Number(SEVERITY[raw]));
    }
  }
  return rules;
}

export function compareEslintSourceStatic(baseText, candidateText, label, approved) {
  const errors = [];
  const review = [];
  const baseRules = extractExplicitRules(baseText);
  const candidateRules = extractExplicitRules(candidateText);
  for (const [rule, before] of baseRules.entries()) {
    if (!candidateRules.has(rule)) {
      if (before > 0) errors.push(`Aturan ESLint dihapus: ${label} ${rule}`);
      continue;
    }
    const after = candidateRules.get(rule);
    if (after < before) {
      errors.push(`Severity ESLint diturunkan: ${label} ${rule} (${before} -> ${after})`);
    } else if (after > before && !approved) {
      review.push(`Aturan ESLint diubah: ${label} ${rule}`);
    }
  }
  for (const rule of MANDATORY_ESLINT_RULES) {
    if (candidateRules.has(rule) && candidateRules.get(rule) < 2) {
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

export function verifyWorkflowSafety(workflows) {
  const errors = [];
  const pr = workflows[".github/workflows/pr.yml"];
  if (
    pr &&
    (!pr.includes("uses: ./.github/workflows/security.yml") ||
      !/verify-required-jobs\.(?:mjs|ts) --require-security/.test(pr) ||
      !/^ {6}- security\r?$/m.test(pr))
  )
    errors.push("Pemeriksaan keamanan wajib pada PR");
  for (const [file, content] of Object.entries(workflows)) {
    if (
      /^\.github\/workflows\/main\.yml$/.test(file) &&
      !/^ {8}run: node scripts\/ci\/strict\.(?:mjs|ts) node scripts\/ci\/run-check\.(?:mjs|ts) --check policy\r?\n {6}- name: [^\n]+\n {8}if: \$\{\{ !cancelled\(\) \}\}\r?\n {8}run: node scripts\/ci\/strict\.(?:mjs|ts) npm run audit:dependencies\r?$/m.test(
        content,
      )
    )
      errors.push(`Audit dependensi wajib sesudah pemeriksaan kebijakan: ${file}`);
    if (/^\.github\/workflows\/(?:fast|pr|main)\.yml$/.test(file)) {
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
