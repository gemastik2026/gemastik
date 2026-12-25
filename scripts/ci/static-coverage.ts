import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import ts from "typescript";
import { MANDATORY_ESLINT_RULES } from "./policy-requirements.ts";

const TS_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const LINT_PATTERN = /\.[cm]?[jt]sx?$/i;
const HANDWRITTEN_JS_PATTERN = /\.(?:js|mjs|cjs)$/i;
const GENERATED_OR_VENDOR = [
  /(?:^|\/)ui-generated\.ts$/,
  /(?:^|\/)database\.types\.ts$/,
  /(?:^|\/)next-env\.d\.ts$/,
  /(?:^|\/)vite-env\.d\.ts$/,
  /(?:^|\/)node_modules\//,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

function trackedFiles(root: string): string[] {
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)));
}

function normalized(root: string, file: string): string {
  return path
    .resolve(file)
    .slice(root.length + 1)
    .replace(/\\/g, "/");
}

export interface CompilerCoverage {
  tsFiles: string[];
  covered: string[];
  missingFromProgram: string[];
  projectMembership: Map<string, string[]>;
  generatedOrVendor: string[];
  diagnostics: string[];
}

export interface LintMissingItem {
  file: string;
  reason: string;
}

export interface LintCoverage {
  lintFiles: string[];
  covered: string[];
  ignored: string[];
  missing: LintMissingItem[];
  configFiles: string[];
  rootConfigPresent: boolean;
}

export interface StaticCoverageReport {
  files: number;
  tsFiles: number;
  compiledFiles: number;
  compilerConfigs: number;
  missingFromProgram: string[];
  generatedOrVendor: string[];
  lintFiles: number;
  lintCovered: number;
  lintIgnored: string[];
  lintMissing: LintMissingItem[];
  errors: string[];
  ok: boolean;
}

export function collectCompilerCoverage(
  root: string,
  files: string[],
  configs: string[],
): CompilerCoverage {
  const projectFiles = new Set<string>();
  const projectMembership = new Map<string, string[]>();
  const diagnostics: string[] = [];
  for (const config of configs) {
    const configPath = path.resolve(root, config);
    const parsed = ts.getParsedCommandLineOfConfigFile(
      configPath,
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(diagnostic) {
          diagnostics.push(
            `${config}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`,
          );
        },
      },
    );
    if (!parsed) continue;
    for (const fileName of parsed.fileNames) {
      const relative = normalized(root, fileName);
      if (!files.includes(relative)) continue;
      projectFiles.add(relative);
      const members = projectMembership.get(relative);
      if (members) members.push(config);
      else projectMembership.set(relative, [config]);
    }
  }
  const tsFiles = files.filter((file) => TS_PATTERN.test(file));
  const missingFromProgram = tsFiles.filter((file) => !projectFiles.has(file));
  const covered = tsFiles.filter((file) => projectFiles.has(file));
  const generatedOrVendor = tsFiles.filter((file) => GENERATED_OR_VENDOR.some((p) => p.test(file)));
  return {
    tsFiles,
    covered,
    missingFromProgram,
    projectMembership,
    generatedOrVendor,
    diagnostics,
  };
}

export async function collectLintCoverage(root: string, files: string[]): Promise<LintCoverage> {
  const configMap = new Map<string, string>();
  const configFiles = files.filter((file) => /(?:^|\/)eslint\.config\.[cm]?[jt]s$/.test(file));
  for (const config of configFiles) {
    const directory = path.posix.dirname(config);
    const key = directory === "." ? "" : directory;
    configMap.set(key, path.resolve(root, config));
  }
  const rootConfig = configMap.get("");
  const lintFiles = files.filter(
    (file) => LINT_PATTERN.test(file) && !file.startsWith("node_modules/"),
  );
  const instances = new Map<string, ESLint>();
  const getInstance = (directory: string, configFile: string): ESLint => {
    const key = `${directory}|${configFile}`;
    const existing = instances.get(key);
    if (existing) return existing;
    const instance = new ESLint({
      cwd: path.resolve(root, directory),
      overrideConfigFile: configFile,
    });
    instances.set(key, instance);
    return instance;
  };
  const missing: LintMissingItem[] = [];
  const ignored: string[] = [];
  const covered: string[] = [];
  const mandatoryRules: readonly string[] = MANDATORY_ESLINT_RULES;
  for (const file of lintFiles) {
    let owner = "";
    for (const key of configMap.keys()) {
      if (key === "") continue;
      if (file.startsWith(`${key}/`) && key.length > owner.length) owner = key;
    }
    const configFile = owner === "" ? rootConfig : configMap.get(owner);
    if (!configFile) {
      missing.push({ file, reason: "tidak ada konfigurasi ESLint" });
      continue;
    }
    const cwd = owner === "" ? "" : owner;
    try {
      const relative = owner === "" ? file : path.posix.relative(owner, file);
      const eslint = getInstance(cwd, configFile);
      const ignoredResult = await eslint.isPathIgnored(path.resolve(root, file));
      if (ignoredResult) {
        ignored.push(file);
        continue;
      }
      const config = await eslint.calculateConfigForFile(relative);
      if (!config || Object.keys(config.rules ?? {}).length === 0) {
        missing.push({ file, reason: "konfigurasi ESLint kosong" });
      } else {
        if (TS_PATTERN.test(file)) {
          const parserOptionsRaw = config.languageOptions["parserOptions"];
          const options = isRecord(parserOptionsRaw) ? parserOptionsRaw : {};
          if (!options["project"] && !options["projectService"])
            missing.push({ file, reason: "parser bertipe tidak aktif" });
          for (const rule of mandatoryRules) {
            const setting = config.rules?.[rule];
            if ((Array.isArray(setting) ? setting[0] : setting) !== 2)
              missing.push({ file, reason: rule + " wajib error" });
          }
        }
        covered.push(file);
      }
    } catch (error) {
      missing.push({ file, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return {
    lintFiles,
    covered,
    ignored,
    missing,
    configFiles,
    rootConfigPresent: Boolean(rootConfig),
  };
}

export async function verifyStaticCoverage(root = process.cwd()): Promise<StaticCoverageReport> {
  const files = trackedFiles(root);
  const configs = files.filter(
    (file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file) && !file.includes("node_modules"),
  );
  const compiler = collectCompilerCoverage(root, files, configs);
  const lint = await collectLintCoverage(root, files);
  const errors: string[] = [];
  for (const diagnostic of compiler.diagnostics) {
    errors.push(`Konfigurasi TypeScript tidak valid: ${diagnostic}`);
  }
  if (compiler.missingFromProgram.length > 0) {
    for (const file of compiler.missingFromProgram) {
      errors.push(`File TypeScript tidak tercakup program compiler: ${file}`);
    }
  }
  for (const item of lint.missing) {
    errors.push(`File tidak tercakup lint ${item.file}: ${item.reason}`);
  }
  for (const file of lint.ignored) {
    if (GENERATED_OR_VENDOR.some((pattern) => pattern.test(file))) continue;
    errors.push(`File diabaikan ESLint: ${file}`);
  }
  const handwrittenJs = files.filter(
    (file) => HANDWRITTEN_JS_PATTERN.test(file) && !file.startsWith("node_modules/"),
  );
  for (const file of handwrittenJs) {
    errors.push(`File JavaScript tulisan tangan tidak diizinkan: ${file}`);
  }
  if (handwrittenJs.length > 0 && lint.configFiles.length === 0) {
    errors.push("Konfigurasi ESLint JavaScript tidak ditemukan");
  }
  return {
    files: files.length,
    tsFiles: compiler.tsFiles.length,
    compiledFiles: compiler.covered.length,
    compilerConfigs: configs.length,
    missingFromProgram: compiler.missingFromProgram,
    generatedOrVendor: compiler.generatedOrVendor,
    lintFiles: lint.lintFiles.length,
    lintCovered: lint.covered.length,
    lintIgnored: lint.ignored,
    lintMissing: lint.missing,
    errors,
    ok: errors.length === 0,
  };
}

async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, "../..");
  const report = await verifyStaticCoverage(root);
  process.stdout.write(
    JSON.stringify(
      {
        files: report.files,
        tsFiles: report.tsFiles,
        compiledFiles: report.compiledFiles,
        compilerConfigs: report.compilerConfigs,
        missingFromProgram: report.missingFromProgram,
        generatedOrVendor: report.generatedOrVendor,
        lintFiles: report.lintFiles,
        lintCovered: report.lintCovered,
        lintIgnored: report.lintIgnored,
        lintMissing: report.lintMissing,
        ok: report.ok,
      },
      null,
      2,
    ) + "\n",
  );
  if (!report.ok) {
    for (const error of report.errors) console.error(error);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
