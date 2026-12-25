import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { evaluateApproval, formatApprovalSummary, hasValidApprovalTag } from "./ci/approval.mjs";
import {
  checkTsConfigRequirements,
  compareEslintSourceStatic,
  compareToolVersions,
  isEslintConfigFile,
  parseJsonc,
  resolveCandidateFile,
  resolveTsConfigOptions,
  verifyKnipConfig,
  verifyPackageScripts,
  verifyToolConfigs,
  verifyWorkflowSafety,
} from "./ci/policy-requirements.mjs";

const SHA = /^[a-f0-9]{40}$/;

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function listFiles(root, revision) {
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean);
}

function reader(root, revision) {
  const cache = new Map();
  return (file) => {
    if (cache.has(file)) return cache.get(file);
    let value;
    try {
      value = git(root, ["show", `${revision}:${file}`]);
    } catch {
      value = null;
    }
    cache.set(file, value);
    return value;
  };
}

function resolveCommit(root, sha) {
  try {
    return git(root, ["rev-parse", "--verify", sha + "^{commit}"]).trim();
  } catch {
    return null;
  }
}

export function verifyTrustedQuality({ root = process.cwd(), base, candidate }) {
  if (!SHA.test(base) || !SHA.test(candidate)) {
    throw new Error("Base dan kandidat harus berupa SHA commit lengkap");
  }
  const baseCommit = resolveCommit(root, base);
  const candidateCommit = resolveCommit(root, candidate);
  if (!baseCommit || !candidateCommit) {
    return { ok: false, errors: ["Base atau kandidat tidak dapat dibaca"], review: [] };
  }
  const approval = evaluateApproval({ root, base: baseCommit, candidate: candidateCommit });
  const tag = hasValidApprovalTag(root, candidateCommit);
  const approved = approval.requiresTag ? tag.valid : true;
  const errors = [];
  const review = [];
  if (approval.hardViolations.length > 0) errors.push(...approval.hardViolations);
  if (approval.requiresTag && !tag.valid) {
    errors.push(
      `Perubahan kontrol CI memerlukan tag quality-approved/${candidateCommit} pada revisi final`,
    );
  }
  const candidateFiles = listFiles(root, candidateCommit);
  const baseFiles = listFiles(root, baseCommit);
  const candidateSet = new Set(candidateFiles);
  const baseSet = new Set(baseFiles);
  const readCandidate = reader(root, candidateCommit);
  const readBase = reader(root, baseCommit);
  const configFiles = candidateFiles.filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file));
  const baseConfigFiles = baseFiles.filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file));
  const candidateConfigs = {};
  for (const file of configFiles) {
    candidateConfigs[file] = resolveTsConfigOptions(file, readCandidate);
  }
  const baseConfigs = {};
  for (const file of baseConfigFiles) {
    baseConfigs[file] = resolveTsConfigOptions(file, readBase);
  }
  for (const file of baseConfigFiles) {
    if (!candidateSet.has(file) && !baseConfigs[file].__solutionOnly) {
      errors.push(`Konfigurasi TypeScript dihapus: ${file}`);
    }
  }
  const tsCheck = checkTsConfigRequirements(candidateConfigs, new Map(Object.entries(baseConfigs)));
  errors.push(...tsCheck.errors);
  if (tsCheck.review.length > 0 && !approved) {
    errors.push(...tsCheck.review);
  }

  const eslintBase = baseFiles.filter(isEslintConfigFile);
  const eslintCandidate = candidateFiles.filter(isEslintConfigFile);
  const comparedCandidateConfigs = new Set();
  for (const file of eslintBase) {
    const candidateFile = resolveCandidateFile(file, candidateSet);
    if (!candidateFile) errors.push(`Konfigurasi ESLint dihapus: ${file}`);
    else {
      comparedCandidateConfigs.add(candidateFile);
      const compared = compareEslintSourceStatic(
        readBase(file) ?? "",
        readCandidate(candidateFile) ?? "",
        candidateFile,
        approved,
      );
      errors.push(...compared.errors);
      if (compared.review.length > 0) review.push(...compared.review);
    }
  }
  for (const file of eslintCandidate) {
    if (comparedCandidateConfigs.has(file) || baseSet.has(file)) continue;
    const compared = compareEslintSourceStatic("", readCandidate(file) ?? "", file, approved);
    errors.push(...compared.errors);
  }

  let manifest = null;
  let baseManifest;
  let lockfile;
  try {
    manifest = JSON.parse((readCandidate("package.json") ?? "").replace(/^\uFEFF/, ""));
  } catch {
    errors.push("package.json kandidat tidak valid");
  }
  try {
    baseManifest = JSON.parse((readBase("package.json") ?? "").replace(/^\uFEFF/, ""));
  } catch {
    baseManifest = null;
  }
  try {
    lockfile = JSON.parse((readCandidate("package-lock.json") ?? "").replace(/^\uFEFF/, ""));
  } catch {
    lockfile = null;
  }
  if (baseManifest) {
    const baseWorkspaceManifests = {};
    for (const workspace of baseManifest.workspaces ?? []) {
      const content = readBase(`${workspace}/package.json`);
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
      const content = readCandidate(`${workspace}/package.json`);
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
  errors.push(...verifyToolConfigs(candidateFiles, readCandidate, new Set(baseFiles), readBase));
  let baseKnipConfig = null;
  const baseKnipFile = baseFiles.find((file) => /(?:^|\/)knip\.json$/.test(file));
  if (baseKnipFile) {
    try {
      baseKnipConfig = parseJsonc(readBase(baseKnipFile) ?? "");
    } catch {
      baseKnipConfig = null;
    }
  }
  const knip = verifyKnipConfig(candidateFiles, manifest, readCandidate, baseKnipConfig);
  errors.push(...knip.errors);
  if (baseKnipConfig && !candidateFiles.some((file) => /(?:^|\/)knip\.json$/.test(file))) {
    errors.push("Konfigurasi Knip dihapus");
  }
  const workflows = {};
  for (const file of candidateFiles.filter((name) => name.startsWith(".github/workflows/"))) {
    workflows[file] = readCandidate(file) ?? "";
  }
  errors.push(...verifyWorkflowSafety(workflows));

  return {
    ok: errors.length === 0 && (review.length === 0 || approved),
    errors: [...new Set(errors)],
    review: [...new Set(review)],
    approval,
    summary: formatApprovalSummary(approval),
  };
}

function main() {
  const args = process.argv.slice(2);
  const base = args[0];
  const candidate = args[1];
  if (!base || !candidate) {
    console.error("Pemakaian: node scripts/verify-trusted-quality.mjs <base-sha> <candidate-sha>");
    process.exit(1);
  }
  const result = verifyTrustedQuality({ root: process.cwd(), base, candidate });
  process.stdout.write(`${result.summary}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summary}\n`);
  }
  for (const message of result.errors) console.error(message);
  for (const message of result.review) {
    if (!result.approval.approved) console.error(message);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
