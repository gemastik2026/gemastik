import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SHA_PATTERN = /^[a-f0-9]{40}$/;
const FORBIDDEN_ROOTS = ["plans", "evidence"] as const;
const MAX_FINDINGS = 20;

export type ForbiddenRoot = (typeof FORBIDDEN_ROOTS)[number];

export interface PrHistoryFinding {
  sha: string;
  roots: ForbiddenRoot[];
}

export type PrHistoryErrorCode =
  | "invalid-sha"
  | "missing-commit"
  | "shallow-repository"
  | "replace-refs"
  | "no-merge-base"
  | "git-failed";

export type PrHistoryStage =
  | "validate-input"
  | "verify-commit"
  | "shallow-check"
  | "replace-check"
  | "merge-base"
  | "rev-list"
  | "ls-tree";

export interface PrHistoryCleanResult {
  status: "clean";
  commitsChecked: number;
}

export interface PrHistoryViolationsResult {
  status: "violations";
  commitsChecked: number;
  violatingCommits: number;
  findings: PrHistoryFinding[];
  remaining: number;
}

export interface PrHistoryErrorResult {
  status: "error";
  code: PrHistoryErrorCode;
  stage: PrHistoryStage;
  detail: string;
}

export type CheckPrHistoryResult =
  PrHistoryCleanResult | PrHistoryViolationsResult | PrHistoryErrorResult;

export interface CheckPrHistoryOptions {
  base: string;
  head: string;
  cwd?: string;
  gitDir?: string;
}

interface GitOutcome {
  status: number | null;
  stdout: string;
  spawnFailed: boolean;
}

function failure(
  code: PrHistoryErrorCode,
  stage: PrHistoryStage,
  detail: string,
): PrHistoryErrorResult {
  return { status: "error", code, stage, detail };
}

function gitEnvironment(gitDir: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  };
  const effectiveGitDir = gitDir ?? env["GIT_DIR"];
  if (effectiveGitDir !== undefined && effectiveGitDir.trim() !== "") {
    env["GIT_DIR"] = effectiveGitDir;
  } else {
    delete env["GIT_DIR"];
  }
  delete env["GIT_WORK_TREE"];
  delete env["GIT_INDEX_FILE"];
  return env;
}

function runGit(args: string[], cwd: string, env: NodeJS.ProcessEnv): GitOutcome {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    spawnFailed: result.error !== undefined,
  };
}

function validateCommit(
  label: "base" | "head",
  sha: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): PrHistoryErrorResult | null {
  const outcome = runGit(["rev-parse", "--verify", "--quiet", sha + "^{commit}"], cwd, env);
  if (outcome.spawnFailed) {
    return failure("git-failed", "verify-commit", `Proses Git gagal saat memeriksa ${label}`);
  }
  if (outcome.status === 0) {
    return null;
  }
  if (outcome.status === 1) {
    return failure("missing-commit", "verify-commit", `Commit ${label} ${sha} tidak ditemukan`);
  }
  return failure("git-failed", "verify-commit", `Git gagal memeriksa commit ${label}`);
}

export function checkPrHistory({
  base,
  head,
  cwd,
  gitDir,
}: CheckPrHistoryOptions): CheckPrHistoryResult {
  const workingDirectory = cwd ?? process.cwd();
  if (!SHA_PATTERN.test(base)) {
    return failure(
      "invalid-sha",
      "validate-input",
      "Base harus berupa SHA commit lengkap (40 heksadesimal huruf kecil)",
    );
  }
  if (!SHA_PATTERN.test(head)) {
    return failure(
      "invalid-sha",
      "validate-input",
      "Head harus berupa SHA commit lengkap (40 heksadesimal huruf kecil)",
    );
  }
  const env = gitEnvironment(gitDir);
  const baseIssue = validateCommit("base", base, workingDirectory, env);
  if (baseIssue) return baseIssue;
  const headIssue = validateCommit("head", head, workingDirectory, env);
  if (headIssue) return headIssue;

  const shallow = runGit(["rev-parse", "--is-shallow-repository"], workingDirectory, env);
  if (shallow.spawnFailed || shallow.status !== 0) {
    return failure("git-failed", "shallow-check", "Git gagal memeriksa status repositori dangkal");
  }
  const shallowValue = shallow.stdout.trim();
  if (shallowValue === "true") {
    return failure(
      "shallow-repository",
      "shallow-check",
      "Repositori Git dangkal (shallow); riwayat lengkap diperlukan",
    );
  }
  if (shallowValue !== "false") {
    return failure(
      "git-failed",
      "shallow-check",
      "Status repositori dangkal tidak dapat dipastikan",
    );
  }

  const replacements = runGit(["replace", "-l"], workingDirectory, env);
  if (replacements.spawnFailed || replacements.status !== 0) {
    return failure("git-failed", "replace-check", "Git gagal memeriksa replace refs");
  }
  if (replacements.stdout.trim() !== "") {
    return failure(
      "replace-refs",
      "replace-check",
      "Repositori memakai replace refs; riwayat asli tidak dapat diverifikasi",
    );
  }
  const graftsPath = runGit(["rev-parse", "--git-path", "info/grafts"], workingDirectory, env);
  if (graftsPath.spawnFailed || graftsPath.status !== 0) {
    return failure("git-failed", "replace-check", "Git gagal memeriksa berkas grafts");
  }
  const graftsFile = graftsPath.stdout.trim();
  if (graftsFile === "") {
    return failure("git-failed", "replace-check", "Lokasi berkas grafts tidak dapat dipastikan");
  }
  const resolvedGrafts = path.isAbsolute(graftsFile)
    ? graftsFile
    : path.resolve(workingDirectory, graftsFile);
  if (existsSync(resolvedGrafts)) {
    return failure(
      "replace-refs",
      "replace-check",
      "Repositori memakai graft; riwayat asli tidak dapat diverifikasi",
    );
  }

  const mergeBase = runGit(["merge-base", base, head], workingDirectory, env);
  if (mergeBase.spawnFailed || mergeBase.status === null) {
    return failure("git-failed", "merge-base", "Proses Git gagal saat mencari leluhur bersama");
  }
  if (mergeBase.status === 1) {
    return failure("no-merge-base", "merge-base", "Tidak ada leluhur bersama antara base dan head");
  }
  if (mergeBase.status !== 0 || !SHA_PATTERN.test(mergeBase.stdout.trim())) {
    return failure("git-failed", "merge-base", "Git gagal mencari leluhur bersama");
  }

  const commits = runGit(["rev-list", `${base}..${head}`], workingDirectory, env);
  if (commits.spawnFailed || commits.status !== 0) {
    return failure("git-failed", "rev-list", "Git gagal mengambil daftar commit PR");
  }
  const shas = commits.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (shas.some((sha) => !SHA_PATTERN.test(sha))) {
    return failure("git-failed", "rev-list", "Daftar commit PR memuat nilai yang tidak valid");
  }

  const findings: PrHistoryFinding[] = [];
  let violatingCommits = 0;
  for (const sha of shas) {
    const tree = runGit(
      ["ls-tree", "--full-tree", "-z", "--name-only", sha, "--", ...FORBIDDEN_ROOTS],
      workingDirectory,
      env,
    );
    if (tree.spawnFailed || tree.status !== 0) {
      return failure("git-failed", "ls-tree", `Git gagal memeriksa isi commit ${sha}`);
    }
    const entries = tree.stdout.split("\0").filter((entry) => entry.length > 0);
    const roots = FORBIDDEN_ROOTS.filter((root) => entries.includes(root));
    if (roots.length === 0) continue;
    violatingCommits += 1;
    if (findings.length < MAX_FINDINGS) {
      findings.push({ sha, roots });
    }
  }

  if (violatingCommits === 0) {
    return { status: "clean", commitsChecked: shas.length };
  }
  return {
    status: "violations",
    commitsChecked: shas.length,
    violatingCommits,
    findings,
    remaining: violatingCommits - findings.length,
  };
}

export function violationAnnotation(finding: PrHistoryFinding): string {
  const labels = finding.roots.map((root) => `${root}/`).join(" dan ");
  const target = finding.roots.length > 1 ? "kedua folder" : "folder tersebut";
  return `PR diblokir. Commit ${finding.sha} memuat ${labels}. Cadangkan berkas lokal di luar repo. Tulis ulang riwayat (rewrite history) branch kerja untuk menghapus ${target} dari semua commit PR. Commit penghapusan baru tidak cukup. Verifikasi ulang lalu push dengan git push --force-with-lease.`;
}

export function formatHistorySummary(result: CheckPrHistoryResult): string {
  if (result.status === "clean") {
    return [
      "## Pemeriksaan riwayat PR",
      "",
      "Tidak ada commit yang memuat plans/ atau evidence/.",
      "",
      `Commit diperiksa: ${String(result.commitsChecked)}`,
    ].join("\n");
  }
  if (result.status === "error") {
    return [
      "## Pemeriksaan riwayat PR",
      "",
      "Pemeriksaan riwayat gagal.",
      "",
      `- Kode: ${result.code}`,
      `- Tahap: ${result.stage}`,
      `- Keterangan: ${result.detail}`,
    ].join("\n");
  }
  const lines = [
    "## Pemeriksaan riwayat PR",
    "",
    `Commit diperiksa: ${String(result.commitsChecked)}`,
    `Commit melanggar: ${String(result.violatingCommits)}`,
    "",
    "| Commit | Root terlarang |",
    "| --- | --- |",
    ...result.findings.map(
      (finding) => `| ${finding.sha} | ${finding.roots.map((root) => `${root}/`).join(", ")} |`,
    ),
  ];
  if (result.remaining > 0) {
    lines.push(
      "",
      `Masih ada ${String(result.remaining)} commit melanggar lain yang tidak ditampilkan.`,
    );
  }
  return lines.join("\n");
}

function usage(): string {
  return "Pemakaian: node scripts/ci/check-pr-history.ts <base-sha> <head-sha> [--github-summary]";
}

function main(): void {
  const args = process.argv.slice(2);
  let githubSummary = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === "--github-summary") {
      githubSummary = true;
      continue;
    }
    if (arg.startsWith("-")) {
      process.stderr.write(`::error::Argumen tidak dikenal: ${arg}\n${usage()}\n`);
      process.exitCode = 2;
      return;
    }
    positional.push(arg);
  }
  if (positional.length !== 2) {
    process.stderr.write(`::error::${usage()}\n`);
    process.exitCode = 2;
    return;
  }
  const base = positional[0] ?? "";
  const head = positional[1] ?? "";
  const result = checkPrHistory({ base, head });
  const summary = formatHistorySummary(result);
  process.stdout.write(`${summary}\n`);
  if (githubSummary) {
    const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryFile) {
      appendFileSync(summaryFile, `${summary}\n`);
    }
  }
  if (result.status === "clean") {
    process.exitCode = 0;
    return;
  }
  if (result.status === "violations") {
    const first = result.findings[0];
    if (first) {
      process.stderr.write(`::error::${violationAnnotation(first)}\n`);
    }
    process.exitCode = 1;
    return;
  }
  process.stderr.write(
    `::error::Pemeriksaan riwayat PR gagal pada tahap ${result.stage} (${result.code}): ${result.detail}\n`,
  );
  process.exitCode = 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
