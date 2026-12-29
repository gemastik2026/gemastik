import { execFileSync } from "node:child_process";
import { stringifyJson } from "./lib/json.ts";

type JsonRecord = Record<string, unknown>;

const QUALITY_TOOL_PACKAGES = [
  "@darraghor/eslint-plugin-nestjs-typed",
  "@eslint/js",
  "@next/eslint-plugin-next",
  "@typescript-eslint/parser",
  "@vitejs/plugin-react",
  "@ysknsid25/eslint-plugin-react",
  "eslint",
  "eslint-import-resolver-typescript",
  "eslint-plugin-import-x",
  "eslint-plugin-jsx-a11y-x",
  "eslint-plugin-react-hooks",
  "eslint-plugin-react-refresh",
  "eslint-plugin-security",
  "globals",
  "knip",
  "next",
  "prettier",
  "typescript",
  "typescript-eslint",
  "vite",
  "vitest",
];

const QUALITY_TOOL_SET = new Set(QUALITY_TOOL_PACKAGES);
const CONTROL_SCRIPT_PATTERNS = [
  /^scripts\/ci\//,
  /^scripts\/ephemeral-staging\//,
  /^infra\/ephemeral-staging\//,
  /^e2e\/synthetic\//,
  /^\.dockerignore$/,
  /^scripts\/quality-protected-paths\.[cm]?[jt]s$/,
  /^systems\/ai-plane\/patches\//,
  /^scripts\/verify-/,
  /^scripts\/test-(?:quality-policy|strict-lint|comments|ci-[^/]+|ephemeral-staging|platform-database|ppid-cross-plane|instansi-cross-plane)\.[cm]?[jt]s$/,
  /^scripts\/verify_comments\.py$/,
  /^scripts\/lint-dockerfiles\.[cm]?[jt]s$/,
  /^scripts\/compose-build\.[cm]?[jt]s$/,
  /^scripts\/regenerate-ai-locks\.py$/,
  /^scripts\/requirements-(?:quality\.(?:in|lock)|lock-generator\.lock)$/,
  /^scripts\/lib\/ci-/,
];
const BROAD_CONFIG_PATTERNS = [
  /(?:^|\/)compose(?:\.[^/]+)?\.ya?ml$/i,
  /(?:^|\/)(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/i,
  /(?:^|\/)requirements[^/]*\.(?:in|txt|lock)$/i,
  /(?:^|\/)models\.lock\.json$/i,
  /(?:^|\/)pyproject\.toml$/i,
];
const CI_CONFIG_PATTERNS = [
  /(?:^|\/)eslint\.config\.[cm]?[jt]s$/,
  /(?:^|\/)tsconfig[^/]*\.json$/,
  /(?:^|\/)jsconfig[^/]*\.json$/,
  /(?:^|\/)knip\.(?:json|[cm]?[jt]s)$/,
  /(?:^|\/)\.prettierrc(?:\.[^/]+)?$/,
  /(?:^|\/)\.prettierignore$/,
  /(?:^|\/)\.sqlfluff(?:ignore)?$/,
  /(?:^|\/)\.hadolint\.yaml$/,
  /(?:^|\/)(?:\.?ruff|ty|pyproject)\.toml$/,
  /(?:^|\/)(?:conftest\.py|pytest\.ini|\.pytest\.ini|\.gitignore)$/,
  /(?:^|\/)vitest\.config\.[cm]?[jt]s$/,
  /(?:^|\/)vite\.config\.test\.[cm]?[jt]s$/,
];
const SHARED_TEST_HELPER_PATTERNS = [
  /(?:^|\/)(?:tests?|test)\/(?:helpers?|setup)(?:\.[^/]+|\/)/i,
  /(?:^|\/)(?:tests?|test)\/(?:fixtures|mocks)\/[^/]+\.(?:[cm]?[jt]sx?|py)$/i,
  /(?:^|\/)scripts\/lib\/[^/]+$/i,
];
const TEST_DATA_FIXTURE =
  /(?:^|\/)(?:tests?|fixtures?|__fixtures__)\/.*\.(?:json|ya?ml|txt|md|csv|ndjson|jsonl|html|xml)$/i;
const TEST_FILE =
  /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|[^/]+_test\.py|test_[^/]+\.py|[^/]+\.bats)$/i;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function exec(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function showJson(root: string, revision: string, file: string): unknown {
  try {
    const raw = exec(root, ["show", `${revision}:${file}`]);
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
    return parsed;
  } catch {
    return null;
  }
}

function changedKeys(beforeInput: unknown, afterInput: unknown): string[] {
  const before = asRecord(beforeInput);
  const after = asRecord(afterInput);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => {
      const beforeValue = before[key];
      const afterValue = after[key];
      return stringifyJson(beforeValue) !== stringifyJson(afterValue);
    })
    .sort();
}

interface ManifestChange {
  ciControl: boolean;
  broadImpact: boolean;
  reasons: string[];
}

function manifestChangeClassification(
  root: string,
  base: string,
  candidate: string,
  file: string,
): ManifestChange {
  const beforeRaw = showJson(root, base, file);
  const afterRaw = showJson(root, candidate, file);
  if (!isRecord(beforeRaw) || !isRecord(afterRaw))
    return {
      ciControl: true,
      broadImpact: true,
      reasons: ["manifest ditambah atau dihapus"],
    };
  const before = beforeRaw;
  const after = afterRaw;
  const reasons: string[] = [];
  let ciControl = false;
  let broadImpact = false;
  if (file === "package.json") {
    if (changedKeys(before["scripts"], after["scripts"]).length > 0) {
      ciControl = true;
      reasons.push("perintah root berubah");
    }
    for (const key of ["workspaces", "engines", "devDependencies"]) {
      if (changedKeys(before[key], after[key]).length > 0) {
        ciControl = true;
        reasons.push(`field root ${key} berubah`);
      }
    }
    const other = changedKeys(before, after).filter(
      (key) => !["scripts", "workspaces", "engines", "devDependencies"].includes(key),
    );
    if (other.length > 0) {
      broadImpact = true;
      reasons.push(`field root berubah: ${other.join(", ")}`);
    }
    return { ciControl, broadImpact, reasons };
  }
  if (file === "package-lock.json") {
    const beforePackages = asRecord(before["packages"]);
    const afterPackages = asRecord(after["packages"]);
    const packageKeys = new Set([...Object.keys(beforePackages), ...Object.keys(afterPackages)]);
    for (const key of packageKeys) {
      if (!key.startsWith("node_modules/")) continue;
      const name = key.slice("node_modules/".length);
      const baseName = name.startsWith("@")
        ? name.split("/").slice(0, 2).join("/")
        : (name.split("/")[0] ?? "");
      if (!QUALITY_TOOL_SET.has(baseName)) continue;
      const left = isRecord(beforePackages[key]) ? beforePackages[key] : {};
      const right = isRecord(afterPackages[key]) ? afterPackages[key] : {};
      if (
        stringifyJson({
          version: left["version"],
          resolved: left["resolved"],
          integrity: left["integrity"],
        }) !==
        stringifyJson({
          version: right["version"],
          resolved: right["resolved"],
          integrity: right["integrity"],
        })
      ) {
        ciControl = true;
        reasons.push(`resolusi alat berubah: ${baseName}`);
      }
    }
    if (changedKeys(before, after).some((key) => key !== "packages")) {
      broadImpact = true;
      reasons.push("metadata lockfile berubah");
    }
    if (!ciControl) {
      broadImpact = true;
      reasons.push("lockfile aplikasi berubah");
    }
    return { ciControl, broadImpact, reasons };
  }
  if (file.endsWith("/package.json") || file === "package.json") {
    if (changedKeys(before["scripts"], after["scripts"]).length > 0) {
      ciControl = true;
      reasons.push("perintah workspace berubah");
    }
    const changedDev = changedKeys(before["devDependencies"], after["devDependencies"]);
    if (changedDev.some((name) => QUALITY_TOOL_SET.has(name))) {
      ciControl = true;
      reasons.push("versi alat lint/tes/typecheck berubah");
    }
    const nonToolDev = changedDev.filter((name) => !QUALITY_TOOL_SET.has(name));
    const dependencyChanges = [
      ...changedKeys(before["dependencies"], after["dependencies"]),
      ...changedKeys(before["optionalDependencies"], after["optionalDependencies"]),
      ...changedKeys(before["peerDependencies"], after["peerDependencies"]),
      ...nonToolDev,
    ];
    if (dependencyChanges.length > 0) {
      broadImpact = true;
      reasons.push("dependensi workspace berubah");
    }
    const other = changedKeys(before, after).filter(
      (key) =>
        ![
          "scripts",
          "devDependencies",
          "dependencies",
          "optionalDependencies",
          "peerDependencies",
        ].includes(key),
    );
    if (other.length > 0) {
      broadImpact = true;
      reasons.push(`field manifest berubah: ${other.join(", ")}`);
    }
    if (!ciControl && !broadImpact) {
      broadImpact = true;
      reasons.push("manifest workspace berubah");
    }
    return { ciControl, broadImpact, reasons };
  }
  return { ciControl: false, broadImpact: true, reasons: ["manifest berubah"] };
}

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

function isTestDataFixture(file: string): boolean {
  return TEST_DATA_FIXTURE.test(file);
}

export function isSharedTestHelper(file: string): boolean {
  if (isTestFile(file)) return false;
  if (isTestDataFixture(file)) return false;
  return SHARED_TEST_HELPER_PATTERNS.some((pattern) => pattern.test(file));
}

function isCiControlPath(file: string): boolean {
  if (file.startsWith(".github/workflows/")) return true;
  if (file === ".github/CODEOWNERS") return true;
  if (file.startsWith(".github/ci/")) return true;
  if (file === "package.json" || file === "package-lock.json") return true;
  if (file.endsWith("/package.json") || file.endsWith("/package-lock.json")) return true;
  if (CI_CONFIG_PATTERNS.some((pattern) => pattern.test(file))) return true;
  if (CONTROL_SCRIPT_PATTERNS.some((pattern) => pattern.test(file))) return true;
  if (file.startsWith("scripts/lib/")) {
    return isSharedTestHelper(file) || !isTestFile(file);
  }
  return false;
}

function isBroadImpactPath(file: string): boolean {
  if (file === "compose.yml" || file === "compose.dev.yml") return true;
  if (BROAD_CONFIG_PATTERNS.some((pattern) => pattern.test(file))) return true;
  if (file === "package.json" || file === "package-lock.json") return true;
  if (file.endsWith("/package.json") || file.endsWith("/package-lock.json")) return true;
  if (isSharedTestHelper(file)) return true;
  return false;
}

interface PathClassification {
  category: string;
  broadImpact: boolean;
  requiresTag: boolean;
  requiresOwner: boolean;
}

function classifyPath(file: string): PathClassification {
  if (isCiControlPath(file)) {
    return {
      category: "ci-control",
      broadImpact: isBroadImpactPath(file),
      requiresTag: true,
      requiresOwner: false,
    };
  }
  if (isBroadImpactPath(file)) {
    return {
      category: "broad-impact",
      broadImpact: true,
      requiresTag: false,
      requiresOwner: true,
    };
  }
  if (isTestFile(file) || isTestDataFixture(file)) {
    return {
      category: "routine",
      broadImpact: false,
      requiresTag: false,
      requiresOwner: false,
    };
  }
  return {
    category: "routine",
    broadImpact: false,
    requiresTag: false,
    requiresOwner: false,
  };
}

export interface ChangeInput {
  status: string | undefined;
  file: string;
}

export interface ChangeDetail {
  path: string;
  status: string | undefined;
  category: string;
  requiresTag: boolean;
  requiresOwner: boolean;
  reasons: string[];
}

function readChangeDetails(
  root: string,
  base: string,
  candidate: string,
  files: readonly ChangeInput[],
): ChangeDetail[] {
  return files.map(({ status, file }) => {
    if (file === "package.json" || file === "package-lock.json" || file.endsWith("/package.json")) {
      const manifest = manifestChangeClassification(root, base, candidate, file);
      const pathClass = classifyPath(file);
      const ciControl =
        manifest.ciControl ||
        (pathClass.category === "ci-control" &&
          file !== "package.json" &&
          file !== "package-lock.json" &&
          !file.endsWith("/package.json"));
      const broadImpact = manifest.broadImpact || pathClass.broadImpact;
      return {
        path: file,
        status,
        category: ciControl ? "ci-control" : broadImpact ? "broad-impact" : "routine",
        requiresTag: ciControl,
        requiresOwner: !ciControl && broadImpact,
        reasons: manifest.reasons.length > 0 ? manifest.reasons : [pathClass.category],
      };
    }
    const pathClass = classifyPath(file);
    return {
      path: file,
      status,
      category: pathClass.category,
      requiresTag: pathClass.requiresTag,
      requiresOwner: pathClass.requiresOwner,
      reasons: [pathClass.category],
    };
  });
}

export interface ChangeClassification {
  category: string;
  requiresTag: boolean;
  requiresCodeowners: boolean;
  files: ChangeDetail[];
  ciControlFiles: string[];
  broadImpactFiles: string[];
  routineFiles: string[];
  testFiles: string[];
  fixtureFiles: string[];
}

export function classifyChange({
  root,
  base,
  candidate,
  files,
}: {
  root: string;
  base: string;
  candidate: string;
  files?: readonly ChangeInput[] | undefined;
}): ChangeClassification {
  const list: readonly ChangeInput[] =
    files ??
    (() => {
      const raw = exec(root, [
        "diff",
        "--no-renames",
        "--name-status",
        "-z",
        base,
        candidate,
        "--",
      ]);
      const parts = raw.split("\0").filter(Boolean);
      const result: ChangeInput[] = [];
      for (let index = 0; index < parts.length; index += 2) {
        const status = parts[index];
        const file = parts[index + 1];
        if (status && file) {
          result.push({ status: status.at(0), file });
        }
      }
      return result;
    })();
  const details = readChangeDetails(root, base, candidate, list);
  const ciControl = details.filter((item) => item.category === "ci-control");
  const broadImpact = details.filter((item) => item.category === "broad-impact");
  const routine = details.filter((item) => item.category === "routine");
  const category =
    ciControl.length > 0 ? "ci-control" : broadImpact.length > 0 ? "broad-impact" : "routine";
  return {
    category,
    requiresTag: ciControl.length > 0,
    requiresCodeowners: ciControl.length > 0 || broadImpact.length > 0,
    files: details,
    ciControlFiles: ciControl.map((item) => item.path),
    broadImpactFiles: broadImpact.map((item) => item.path),
    routineFiles: routine.map((item) => item.path),
    testFiles: details.filter((item) => isTestFile(item.path)).map((item) => item.path),
    fixtureFiles: details.filter((item) => isTestDataFixture(item.path)).map((item) => item.path),
  };
}
