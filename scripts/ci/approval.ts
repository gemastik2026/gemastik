import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { classifyChange } from "../quality-protected-paths.ts";
import { compareTestInventory, formatTestChanges } from "./test-inventory.ts";

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export interface ApprovalTag {
  present: boolean;
  valid: boolean;
  resolved?: string | undefined;
}

interface ChangeDetail {
  path: string;
  status: string | undefined;
  category: string;
  requiresTag: boolean;
  requiresOwner: boolean;
  reasons: string[];
}

interface ChangeClassification {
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

export function hasValidApprovalTag(root: string, candidate: string): ApprovalTag {
  const ref = `refs/tags/quality-approved/${candidate}`;
  try {
    const exists = execFileSync("git", ["show-ref", "--verify", "--quiet", ref], {
      cwd: root,
      stdio: "ignore",
    });
    void exists;
  } catch {
    return { present: false, valid: false };
  }
  try {
    const resolved = git(root, ["rev-parse", ref + "^{commit}"]).trim();
    return { present: true, valid: resolved === candidate, resolved };
  } catch {
    return { present: true, valid: false };
  }
}

export function evaluateApproval({
  root = process.cwd(),
  base,
  candidate,
  trusted = false,
}: {
  root?: string;
  base: string;
  candidate: string;
  trusted?: boolean;
}) {
  if (!/^[a-f0-9]{40}$/.test(base) || !/^[a-f0-9]{40}$/.test(candidate)) {
    throw new Error("Base dan kandidat harus berupa SHA commit lengkap");
  }
  let mergeBase: string;
  try {
    mergeBase = git(root, ["merge-base", base, candidate]).trim() || base;
  } catch {
    mergeBase = base;
  }
  const classification: ChangeClassification = classifyChange({
    root,
    base: mergeBase,
    candidate,
  });
  const tests = compareTestInventory(root, mergeBase, candidate);
  const tag = hasValidApprovalTag(root, candidate);
  const needsTag = classification.requiresTag || tests.policyReviewRequired;
  const hardViolations = [...tests.hardViolations];
  const reasons: string[] = [];
  if (classification.requiresTag) {
    reasons.push("Perubahan kontrol CI memerlukan tag quality-approved/<head-sha>");
  }
  if (tests.policyReviewRequired) {
    reasons.push("Perubahan inventaris atau koleksi tes memerlukan peninjauan kebijakan");
  }
  return {
    base,
    mergeBase,
    candidate,
    trusted,
    category: classification.category,
    requiresTag: needsTag,
    requiresCodeowners: classification.requiresCodeowners,
    tag,
    approved: needsTag ? tag.valid : true,
    tagRequiredReasons: reasons,
    hardViolations,
    files: classification.files,
    ciControlFiles: classification.ciControlFiles,
    broadImpactFiles: classification.broadImpactFiles,
    routineFiles: classification.routineFiles,
    testFiles: classification.testFiles,
    fixtureFiles: classification.fixtureFiles,
    tests,
  };
}

export type ApprovalResult = ReturnType<typeof evaluateApproval>;

export function formatApprovalSummary(result: ApprovalResult): string {
  const lines: string[] = [];
  lines.push("## Klasifikasi persetujuan");
  lines.push("");
  lines.push(`Kategori: \`${result.category}\``);
  lines.push(`Butuh tag admin: \`${String(result.requiresTag)}\``);
  lines.push(`Butuh CODEOWNERS: \`${String(result.requiresCodeowners)}\``);
  lines.push(`Tag valid: \`${String(result.tag.valid)}\``);
  if (result.tagRequiredReasons.length > 0) {
    lines.push("");
    lines.push("Alasan tag:");
    for (const reason of result.tagRequiredReasons) lines.push(`- ${reason}`);
  }
  const groups: Array<[string, string[]]> = [
    ["Kontrol CI", result.ciControlFiles],
    ["Dampak luas", result.broadImpactFiles],
    ["Rutin", result.routineFiles],
    ["Tes", result.testFiles],
    ["Fixture data", result.fixtureFiles],
  ];
  for (const [label, files] of groups) {
    if (files.length === 0) continue;
    lines.push("");
    lines.push(`${label} (${String(files.length)}):`);
    for (const file of files) lines.push(`- \`${file}\``);
  }
  lines.push("");
  lines.push(formatTestChanges(result.tests));
  if (result.hardViolations.length > 0) {
    lines.push("Pelanggaran keras:");
    for (const violation of result.hardViolations) lines.push(`- ${violation}`);
    lines.push("");
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const options: {
    json: boolean;
    summary: boolean;
    enforceTag: boolean;
    trusted: boolean;
    base?: string | undefined;
    candidate?: string | undefined;
  } = { json: false, summary: false, enforceTag: false, trusted: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--base") options.base = args[++index];
    else if (arg === "--candidate") options.candidate = args[++index];
    else if (arg === "--json") options.json = true;
    else if (arg === "--summary") options.summary = true;
    else if (arg === "--enforce-tag") options.enforceTag = true;
    else if (arg === "--trusted") options.trusted = true;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (!options.base || !options.candidate) {
    throw new Error(
      "Pemakaian: node scripts/ci/approval.ts --base <sha> --candidate <sha> [--enforce-tag] [--json]",
    );
  }
  const result = evaluateApproval({
    root: process.cwd(),
    base: options.base,
    candidate: options.candidate,
    trusted: options.trusted,
  });
  const text = options.json
    ? JSON.stringify(result, null, 2) + "\n"
    : formatApprovalSummary(result);
  process.stdout.write(text);
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (options.summary && summaryFile) {
    const fs = await import("node:fs");
    fs.appendFileSync(summaryFile, `${formatApprovalSummary(result)}\n`);
  }
  if (result.hardViolations.length > 0) {
    for (const violation of result.hardViolations) console.error(violation);
    process.exitCode = 1;
  } else if (options.enforceTag && !result.approved) {
    for (const reason of result.tagRequiredReasons) console.error(reason);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
