import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import {
  checkTsConfigRequirements,
  compareEslintSourceStatic,
  compareToolVersions,
  isEslintConfigFile,
  MANDATORY_ESLINT_RULES,
  NEST_RULE_PROBES,
  parseJsonc,
  resolveCandidateFile,
  resolveTsConfigOptions,
  verifyKnipConfig,
  verifyPackageScripts,
  verifyToolConfigs,
  verifyWorkflowSafety,
} from "./ci/policy-requirements.mjs";
import { verifyStaticCoverage } from "./ci/static-coverage.mjs";
import { hasValidApprovalTag } from "./ci/approval.mjs";

const SHA = /^[a-f0-9]{40}$/;
const NEST_WORKSPACES = new Set([
  "systems/platform/api",
  "systems/ppid/api",
  "systems/ppid/mcp-server",
  "systems/dukcapil/api",
  "systems/dukcapil/mcp-server",
  "systems/dpmptsp/api",
  "systems/dpmptsp/mcp-server",
]);
const MATERIALIZED =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|eslint\.config\.[cm]?[jt]s|knip\.json)$/;
const SAMPLE_FILES = [
  "src/main.ts",
  "src/view.tsx",
  "scripts/build.mjs",
  "scripts/build.ts",
  "src/main.test.ts",
  "tests/main.ts",
  "tests/fixtures/demo.ts",
  "src/demo.module.ts",
  "dist/main.ts",
];

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function treeFiles(root, revision) {
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean);
}

function listCandidateFiles(root) {
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)));
}

function readBaseFile(root, base, file) {
  try {
    return git(root, ["show", `${base}:${file}`]);
  } catch {
    return null;
  }
}

function severity(value) {
  if (value === undefined) return 0;
  const first = Array.isArray(value) ? value[0] : value;
  if (first === "error" || first === 2) return 2;
  if (first === "warn" || first === 1) return 1;
  return 0;
}

function ruleOptions(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(1);
}

async function effective(root, workspace, files, requireInlineConfig) {
  const cwd = path.resolve(root, workspace);
  const eslint = new ESLint({ cwd });
  const entries = {};
  const parserEntries = {};
  const workspaceFiles = files
    .filter((file) => file.startsWith(`${workspace}/`) && /\.[cm]?[jt]sx?$/.test(file))
    .map((file) => file.slice(workspace.length + 1));
  for (const file of new Set([...SAMPLE_FILES, ...workspaceFiles])) {
    const config = await eslint.calculateConfigForFile(file);
    if (!config) {
      entries[file] = null;
      parserEntries[file] = null;
      continue;
    }
    if (requireInlineConfig && !config.linterOptions?.noInlineConfig) {
      throw new Error(`${workspace} allows inline ESLint configuration for ${file}`);
    }
    entries[file] = config.rules ?? {};
    const options = config.languageOptions?.parserOptions ?? {};
    parserEntries[file] = {
      projectService: options.projectService ?? null,
      project: options.project ?? null,
    };
  }
  const manifestPath = path.join(cwd, "package.json");
  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""))
    : {};
  return { entries, parserEntries, manifest };
}

function verifyAbsoluteEslint(workspace, candidate) {
  const errors = [];
  const review = [];
  const typedFiles = Object.keys(candidate.entries).filter(
    (file) => /\.[cm]?tsx?$/.test(file) && file !== "dist/main.ts",
  );
  for (const file of typedFiles) {
    const config = candidate.entries[file];
    if (!config) {
      errors.push(`Konfigurasi ESLint tidak tersedia untuk ${workspace}/${file}`);
      continue;
    }
    for (const rule of MANDATORY_ESLINT_RULES) {
      if (severity(config[rule]) !== 2) {
        errors.push(`Aturan wajib ESLint bukan error untuk ${workspace}/${file}: ${rule}`);
      }
    }
    const parser = candidate.parserEntries[file];
    if (!parser || (!parser.projectService && !parser.project)) {
      errors.push(`Parser proyek bertipe tidak aktif untuk ${workspace}/${file}`);
    }
  }
  if (NEST_WORKSPACES.has(workspace)) {
    for (const file of typedFiles.filter((file) => file.endsWith(".ts"))) {
      const config = candidate.entries[file];
      if (!config) continue;
      for (const rule of NEST_RULE_PROBES) {
        if (severity(config[rule]) !== 2) {
          errors.push(`Aturan NestJS wajib bukan error untuk ${workspace}/${file}: ${rule}`);
        }
      }
      const nestRules = Object.keys(config).filter((rule) =>
        rule.startsWith("@darraghor/nestjs-typed/"),
      );
      if (nestRules.length === 0) {
        errors.push(`Plugin NestJS tidak aktif untuk ${workspace}/${file}`);
      }
    }
    for (const file of typedFiles.filter((file) => file.endsWith(".module.ts"))) {
      const moduleConfig = candidate.entries[file];
      if (moduleConfig) {
        if (severity(moduleConfig["@typescript-eslint/no-extraneous-class"]) !== 2) {
          errors.push(`Aturan no-extraneous-class bukan error untuk berkas modul ${workspace}`);
        }
        if (severity(moduleConfig["local/require-nest-module-decorator"]) !== 2) {
          errors.push(`Pemeriksaan dekorator modul tidak aktif untuk ${workspace}/${file}`);
        }
      }
    }
  }
  return { errors, review };
}

export async function verifyQualityPolicy({ root = process.cwd(), base, candidate, approved }) {
  if (!SHA.test(base) || !SHA.test(candidate)) {
    throw new Error("Base dan kandidat harus berupa SHA commit lengkap");
  }
  const errors = [];
  const review = [];
  const candidateFiles = listCandidateFiles(root);
  const baseFiles = treeFiles(root, base);
  const candidateSet = new Set(candidateFiles);
  const baseSet = new Set(baseFiles);
  const tag = hasValidApprovalTag(root, candidate);
  const approvedFinal = approved === undefined ? tag.valid : approved;
  const candidateRead = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return null;
    }
  };
  const baseRead = (file) => readBaseFile(root, base, file);
  let manifest = null;
  let baseManifest;
  let lockfile;
  try {
    manifest = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""),
    );
  } catch {
    errors.push("package.json kandidat tidak valid");
  }
  try {
    baseManifest = JSON.parse((baseRead("package.json") ?? "").replace(/^\uFEFF/, ""));
  } catch {
    baseManifest = null;
  }
  try {
    lockfile = JSON.parse(
      readFileSync(path.join(root, "package-lock.json"), "utf8").replace(/^\uFEFF/, ""),
    );
  } catch {
    lockfile = null;
  }
  if (baseManifest) {
    const baseWorkspaceManifests = {};
    for (const workspace of baseManifest.workspaces ?? []) {
      const content = baseRead(`${workspace}/package.json`);
      if (content) {
        try {
          baseWorkspaceManifests[workspace] = JSON.parse(content.replace(/^\uFEFF/, ""));
        } catch {
          baseWorkspaceManifests[workspace] = {};
        }
      }
    }
    baseManifest.__workspaceManifests = baseWorkspaceManifests;
  }
  if (manifest) {
    const workspaceManifests = {};
    for (const workspace of manifest.workspaces ?? []) {
      const content =
        candidateRead(`${workspace}/package.json`) ?? baseRead(`${workspace}/package.json`);
      if (content) {
        try {
          workspaceManifests[workspace] = JSON.parse(content.replace(/^\uFEFF/, ""));
        } catch {
          errors.push(`Manifest workspace tidak valid: ${workspace}`);
        }
      }
    }
    manifest.__workspaceManifests = workspaceManifests;
  }
  errors.push(...compareToolVersions(manifest, lockfile, baseManifest));
  errors.push(...verifyPackageScripts(manifest, baseManifest, candidateFiles));
  errors.push(...verifyToolConfigs(candidateFiles, candidateRead, new Set(baseFiles), baseRead));
  let baseKnipConfig = null;
  const baseKnipFile = baseFiles.find((file) => /(?:^|\/)knip\.json$/.test(file));
  if (baseKnipFile) {
    try {
      baseKnipConfig = parseJsonc(baseRead(baseKnipFile) ?? "");
    } catch {
      baseKnipConfig = null;
    }
  }
  errors.push(...verifyKnipConfig(candidateFiles, manifest, candidateRead, baseKnipConfig).errors);
  const workflows = {};
  for (const file of candidateFiles.filter((name) => name.startsWith(".github/workflows/"))) {
    workflows[file] = candidateRead(file) ?? "";
  }
  errors.push(...verifyWorkflowSafety(workflows));

  const candidateConfigFiles = candidateFiles.filter((file) =>
    /(?:^|\/)tsconfig[^/]*\.json$/.test(file),
  );
  const baseConfigFiles = baseFiles.filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file));
  const candidateConfigs = {};
  for (const file of candidateConfigFiles) {
    candidateConfigs[file] = resolveTsConfigOptions(file, candidateRead);
  }
  const baseConfigs = {};
  for (const file of baseConfigFiles) {
    baseConfigs[file] = resolveTsConfigOptions(file, baseRead);
  }
  for (const file of baseConfigFiles) {
    if (!candidateSet.has(file) && !baseConfigs[file].__solutionOnly) {
      errors.push(`Konfigurasi TypeScript dihapus: ${file}`);
    }
  }
  const tsCheck = checkTsConfigRequirements(candidateConfigs, new Map(Object.entries(baseConfigs)));
  errors.push(...tsCheck.errors);
  review.push(...tsCheck.review);

  const eslintBaseFiles = baseFiles.filter(isEslintConfigFile);
  const eslintCandidateFiles = candidateFiles.filter(isEslintConfigFile);
  const comparedCandidateConfigs = new Set();
  for (const file of eslintBaseFiles) {
    const candidateFile = resolveCandidateFile(file, candidateSet);
    if (!candidateFile) {
      errors.push(`Konfigurasi ESLint dihapus: ${file}`);
      continue;
    }
    comparedCandidateConfigs.add(candidateFile);
    const compared = compareEslintSourceStatic(
      baseRead(file) ?? "",
      candidateRead(candidateFile) ?? "",
      candidateFile,
      approvedFinal,
    );
    errors.push(...compared.errors);
    review.push(...compared.review);
  }
  for (const file of eslintCandidateFiles) {
    if (comparedCandidateConfigs.has(file) || baseSet.has(file)) continue;
    const compared = compareEslintSourceStatic("", candidateRead(file) ?? "", file, approvedFinal);
    errors.push(...compared.errors);
    review.push(...compared.review);
  }

  const reference = mkdtempSync(path.join(tmpdir(), "quality-reference-"));
  try {
    for (const file of baseFiles.filter((name) => MATERIALIZED.test(name))) {
      const content = baseRead(file);
      if (content === null) continue;
      const target = path.resolve(reference, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    try {
      const nodeModules = path.resolve(root, "node_modules");
      if (existsSync(nodeModules)) {
        symlinkSync(nodeModules, path.join(reference, "node_modules"), "junction");
      }
    } catch {
      void 0;
    }
    const workspaces = new Set([
      ...(baseManifest?.workspaces ?? []),
      ...(manifest?.workspaces ?? []),
    ]);
    const unionFiles = [...new Set([...baseFiles, ...candidateFiles])];
    for (const workspace of [...workspaces].sort()) {
      const workspacePath = path.resolve(root, workspace);
      if (
        !existsSync(path.join(workspacePath, "package.json")) &&
        !baseSet.has(`${workspace}/package.json`)
      ) {
        continue;
      }
      const baseEffective = await effective(reference, workspace, baseFiles, false);
      const candidateEffective = await effective(root, workspace, unionFiles, true);
      if (!candidateEffective.manifest.scripts?.lint?.includes("--max-warnings 0")) {
        errors.push(`Skrip lint ${workspace} wajib memakai --max-warnings 0`);
      }
      if (candidateEffective.manifest.scripts?.lint?.includes("--fix")) {
        errors.push(`Skrip lint ${workspace} tidak boleh memakai --fix`);
      }
      for (const [file, beforeRules] of Object.entries(baseEffective.entries)) {
        if (!beforeRules) continue;
        const afterRules = candidateEffective.entries[file];
        if (!afterRules) {
          errors.push(`Cakupan lint dihapus: ${workspace}/${file}`);
          continue;
        }
        for (const [rule, previous] of Object.entries(beforeRules)) {
          const previousSeverity = severity(previous);
          const next = afterRules[rule];
          if (previousSeverity === 0) continue;
          if (severity(next) < previousSeverity) {
            errors.push(
              `Aturan ESLint dilemahkan: ${workspace}/${file} ${rule} (${previousSeverity} -> ${severity(next)})`,
            );
            continue;
          }
          if (!isDeepStrictEqual(ruleOptions(previous), ruleOptions(next))) {
            if (severity(next) > previousSeverity) {
              review.push(`Opsi aturan ESLint berubah: ${workspace}/${file} ${rule}`);
            } else {
              errors.push(`Opsi aturan ESLint berubah: ${workspace}/${file} ${rule}`);
            }
          }
        }
      }
      const absolute = verifyAbsoluteEslint(workspace, candidateEffective);
      errors.push(...absolute.errors);
      if (!baseSet.has(`${workspace}/package.json`) && !baseEffective.entries["src/main.ts"]) {
        continue;
      }
    }
  } finally {
    rmSync(reference, { recursive: true, force: true });
  }

  let coverage = null;
  try {
    coverage = await verifyStaticCoverage(root);
    errors.push(...coverage.errors);
  } catch (error) {
    errors.push(
      `Verifikasi cakupan statis gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (review.length > 0 && !approvedFinal) {
    errors.push(...review);
  }
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    review: [...new Set(review)],
    coverage,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const [base, candidate] = args;
  if (!base || !candidate) {
    console.error("Pemakaian: node scripts/verify-quality-policy.mjs <base-sha> <candidate-sha>");
    process.exit(1);
  }
  const result = await verifyQualityPolicy({
    root: process.cwd(),
    base,
    candidate,
  });
  if (result.coverage) {
    console.log(
      `Cakupan statis: ${result.coverage.compiledFiles}/${result.coverage.tsFiles} file TS dalam program compiler, ${result.coverage.lintCovered}/${result.coverage.lintFiles} file tercakup ESLint.`,
    );
  }
  if (result.ok) {
    console.log("Kebijakan kualitas dan konfigurasi efektif memenuhi persyaratan minimum");
  } else {
    for (const error of result.errors) console.error(error);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
