import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import ts from "typescript";
import { MANDATORY_ESLINT_RULES } from "./policy-requirements.mjs";

const TS_PATTERN = /\.(?:ts|tsx|mts|cts)$/i;
const LINT_PATTERN = /\.[cm]?[jt]sx?$/i;
const GENERATED_OR_VENDOR = [
  /(?:^|\/)ui-generated\.ts$/,
  /(?:^|\/)database\.types\.ts$/,
  /(?:^|\/)next-env\.d\.ts$/,
  /(?:^|\/)vite-env\.d\.ts$/,
  /(?:^|\/)node_modules\//,
];

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function trackedFiles(root) {
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)));
}

function normalized(root, file) {
  return path
    .resolve(file)
    .slice(root.length + 1)
    .replace(/\\/g, "/");
}

export function collectCompilerCoverage(root, files, configs) {
  const projectFiles = new Set();
  const projectMembership = new Map();
  const diagnostics = [];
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
      if (!projectMembership.has(relative)) projectMembership.set(relative, []);
      projectMembership.get(relative).push(config);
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

export async function collectLintCoverage(root, files) {
  const configMap = new Map();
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
  const instances = new Map();
  const getInstance = (directory, configFile) => {
    const key = `${directory}|${configFile}`;
    if (!instances.has(key)) {
      instances.set(
        key,
        new ESLint({
          cwd: path.resolve(root, directory),
          overrideConfigFile: configFile,
        }),
      );
    }
    return instances.get(key);
  };
  const missing = [];
  const ignored = [];
  const covered = [];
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
          const options = config.languageOptions?.parserOptions;
          if (!options?.project && !options?.projectService)
            missing.push({ file, reason: "parser bertipe tidak aktif" });
          for (const rule of MANDATORY_ESLINT_RULES) {
            const setting = config.rules[rule];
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

export async function verifyStaticCoverage(root = process.cwd()) {
  const files = trackedFiles(root);
  const configs = files.filter(
    (file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file) && !file.includes("node_modules"),
  );
  const compiler = collectCompilerCoverage(root, files, configs);
  const lint = await collectLintCoverage(root, files);
  const errors = [];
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
  if (files.some((file) => /\.(?:js|mjs|cjs)$/.test(file)) && lint.configFiles.length === 0) {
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

async function main() {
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
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
