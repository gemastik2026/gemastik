import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  evaluateApproval,
  formatApprovalSummary,
  hasValidApprovalTag,
  type ApprovalResult,
} from "./ci/approval.ts";
import { checkPrHistory, violationAnnotation } from "./ci/check-pr-history.ts";
import {
  checkTsConfigRequirements,
  compareEslintSourceStatic,
  compareToolVersions,
  isEslintConfigFile,
  normalizeManifest,
  normalizeWorkspaceManifest,
  parseJsonc,
  resolveCandidateFile,
  resolveTsConfigOptions,
  verifyKnipConfig,
  verifyPackageScripts,
  verifyToolConfigs,
  verifyWorkflowSafety,
  type ManifestData,
  type WorkspaceManifestData,
} from "./ci/policy-requirements.ts";

const SHA = /^[a-f0-9]{40}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function listFiles(root: string, revision: string): string[] {
  return git(root, ["ls-tree", "-r", "-z", "--name-only", revision]).split("\0").filter(Boolean);
}

function reader(root: string, revision: string): (file: string) => string | null {
  const cache = new Map<string, string | null>();
  return (file: string): string | null => {
    const cached = cache.get(file);
    if (cached !== undefined) return cached;
    let value: string | null;
    try {
      value = git(root, ["show", `${revision}:${file}`]);
    } catch {
      value = null;
    }
    cache.set(file, value);
    return value;
  };
}

function resolveCommit(root: string, sha: string): string | null {
  try {
    return git(root, ["rev-parse", "--verify", sha + "^{commit}"]).trim();
  } catch {
    return null;
  }
}

export interface VerifyTrustedQualityInput {
  root?: string;
  base: string;
  candidate: string;
}

export interface VerifyTrustedQualityResult {
  ok: boolean;
  errors: string[];
  review: string[];
  approval?: ApprovalResult;
  summary?: string;
}

export function verifyTrustedQuality({
  root = process.cwd(),
  base,
  candidate,
}: VerifyTrustedQualityInput): VerifyTrustedQualityResult {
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
  const errors: string[] = [];
  const review: string[] = [];
  const history = checkPrHistory({ base: baseCommit, head: candidateCommit, cwd: root });
  if (history.status === "violations") {
    const headline = `Riwayat PR memuat plans/ atau evidence/ pada ${String(history.violatingCommits)} commit`;
    const first = history.findings[0];
    errors.push(first ? `${headline}: ${violationAnnotation(first)}` : headline);
  } else if (history.status === "error") {
    errors.push(
      `Pemeriksaan riwayat PR gagal pada tahap ${history.stage} (${history.code}): ${history.detail}`,
    );
  }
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
  const candidateConfigs: Record<string, unknown> = {};
  for (const file of configFiles) {
    candidateConfigs[file] = resolveTsConfigOptions(file, readCandidate);
  }
  const baseConfigs: Record<string, unknown> = {};
  for (const file of baseConfigFiles) {
    baseConfigs[file] = resolveTsConfigOptions(file, readBase);
  }
  for (const file of baseConfigFiles) {
    const config = baseConfigs[file];
    if (!candidateSet.has(file) && !(isRecord(config) && config["__solutionOnly"] === true)) {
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
  const comparedCandidateConfigs = new Set<string>();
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

  let manifest: ManifestData | null = null;
  let baseManifest: ManifestData | null = null;
  let lockfile: unknown = null;
  try {
    const parsed: unknown = JSON.parse(
      (readCandidate("package.json") ?? "").replace(/^\uFEFF/, ""),
    );
    manifest = normalizeManifest(parsed);
  } catch {
    errors.push("package.json kandidat tidak valid");
  }
  try {
    const parsed: unknown = JSON.parse((readBase("package.json") ?? "").replace(/^\uFEFF/, ""));
    baseManifest = normalizeManifest(parsed);
  } catch {
    baseManifest = null;
  }
  try {
    lockfile = JSON.parse((readCandidate("package-lock.json") ?? "").replace(/^\uFEFF/, ""));
  } catch {
    lockfile = null;
  }
  if (baseManifest) {
    const baseWorkspaceManifests: Record<string, WorkspaceManifestData> = {};
    for (const workspace of baseManifest.workspaces) {
      const content = readBase(`${workspace}/package.json`);
      if (content) {
        try {
          const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ""));
          baseWorkspaceManifests[workspace] = normalizeWorkspaceManifest(parsed);
        } catch {
          baseWorkspaceManifests[workspace] = normalizeWorkspaceManifest({});
        }
      }
    }
    baseManifest.__workspaceManifests = baseWorkspaceManifests;
  }
  if (manifest) {
    const workspaceManifests: Record<string, WorkspaceManifestData> = {};
    for (const workspace of manifest.workspaces) {
      const content = readCandidate(`${workspace}/package.json`);
      if (content) {
        try {
          const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ""));
          workspaceManifests[workspace] = normalizeWorkspaceManifest(parsed);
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
  let baseKnipConfig: unknown = null;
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
  const workflows: Record<string, string> = {};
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

function main(): void {
  const args = process.argv.slice(2);
  const base = args[0];
  const candidate = args[1];
  if (!base || !candidate) {
    console.error("Pemakaian: node scripts/verify-trusted-quality.ts <base-sha> <candidate-sha>");
    process.exit(1);
  }
  const result = verifyTrustedQuality({ root: process.cwd(), base, candidate });
  process.stdout.write(`${result.summary ?? ""}\n`);
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `${result.summary ?? ""}\n`);
  }
  for (const message of result.errors) console.error(message);
  for (const message of result.review) {
    if (!result.approval?.approved) console.error(message);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
