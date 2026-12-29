import { existsSync, readFileSync, appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function displayValue(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return fallback;
}

function readJson(
  envValue: string | undefined,
  fileValue: string | null | undefined,
  fallback: unknown,
): unknown {
  if (envValue) return JSON.parse(envValue) as unknown;
  if (fileValue && existsSync(fileValue)) {
    return JSON.parse(readFileSync(fileValue, "utf8")) as unknown;
  }
  return fallback;
}

export interface VerifyRequiredJobsResult {
  ok: boolean;
  errors: string[];
  expected: string[];
  actual: Record<string, unknown>;
  summary: string;
}

export function verifyRequiredJobs({
  selection,
  needs,
  jobResults,
  mode = "pr",
  requireSecurity = false,
  expectedJobs,
}: {
  selection?: unknown;
  needs?: unknown;
  jobResults?: unknown;
  mode?: string;
  requireSecurity?: boolean;
  expectedJobs?: unknown;
}): VerifyRequiredJobsResult {
  const errors: string[] = [];
  const expected = new Set<string>();
  let prJobs: string[] = [];
  const selectionRecord = isRecord(selection) ? selection : null;
  const jobsRecord =
    selectionRecord && isRecord(selectionRecord["jobs"]) ? selectionRecord["jobs"] : null;
  if (expectedJobs !== undefined) {
    const list =
      isRecord(expectedJobs) && isUnknownArray(expectedJobs["jobs"])
        ? expectedJobs["jobs"]
        : isUnknownArray(expectedJobs)
          ? expectedJobs
          : null;
    if (!list) {
      errors.push("Daftar pekerjaan wajib yang diharapkan tidak valid");
    } else {
      for (const entry of list) {
        if (typeof entry !== "string" || entry.length === 0) {
          errors.push("Entri pekerjaan wajib tidak valid");
          continue;
        }
        if (expected.has(entry)) {
          errors.push(`Pekerjaan wajib duplikat: ${entry}`);
          continue;
        }
        expected.add(entry);
      }
    }
    if (expected.size === 0) {
      errors.push("Daftar pekerjaan wajib yang diharapkan kosong");
    }
  } else {
    const prJobsRaw = jobsRecord ? jobsRecord[mode] : undefined;
    prJobs = isUnknownArray(prJobsRaw)
      ? prJobsRaw.filter((item): item is string => typeof item === "string")
      : [];
    for (const job of ["changes", ...prJobs]) expected.add(job);
    if (mode === "main") expected.add("prepare");
    if (requireSecurity) expected.add("security");
    if (!selection || !isUnknownArray(jobsRecord?.[mode])) {
      errors.push("Seleksi dampak tidak tersedia; daftar pekerjaan wajib tidak dapat dibuat");
    }
    if (selectionRecord?.["fullCoverage"]) {
      for (const job of prJobs) expected.add(job);
    }
  }
  const actual = new Map<string, unknown>();
  if (isUnknownArray(jobResults)) {
    for (const item of jobResults) {
      const itemRecord = isRecord(item) ? item : {};
      const name = itemRecord["name"] ?? itemRecord["job"];
      if (typeof name !== "string" || !name) {
        errors.push("Hasil pekerjaan tanpa nama");
        continue;
      }
      if (actual.has(name)) errors.push(`Hasil pekerjaan duplikat: ${name}`);
      actual.set(name, itemRecord["result"] ?? itemRecord["conclusion"] ?? "missing");
    }
  } else if (isRecord(needs)) {
    for (const [name, value] of Object.entries(needs)) {
      const valueRecord = isRecord(value) ? value : {};
      actual.set(name, valueRecord["result"] ?? "missing");
    }
  }
  for (const name of expected) {
    if (!actual.has(name)) {
      errors.push(`Pekerjaan wajib hilang dari hasil: ${name}`);
      continue;
    }
    const result = actual.get(name);
    if (result !== "success") {
      errors.push(`Pekerjaan wajib ${name} berstatus ${displayValue(result, "unknown")}`);
    }
  }
  for (const [name, result] of actual.entries()) {
    if (expected.has(name)) continue;
    if (result === "failure" || result === "cancelled" || result === "timed_out") {
      errors.push(`Pekerjaan ${name} gagal atau dibatalkan (${result})`);
    }
    if (result !== "skipped") {
      errors.push(
        `Pekerjaan tidak terduga dijalankan: ${name} (${displayValue(result, "unknown")})`,
      );
    }
  }
  for (const name of expected) {
    if (
      !["changes", "prepare", "security"].includes(name) &&
      prJobs.length > 0 &&
      !prJobs.includes(name)
    ) {
      errors.push(`Nama pekerjaan tidak dikenal pada seleksi: ${name}`);
    }
  }
  const table = [...expected]
    .sort()
    .map((name) => `| ${name} | ${displayValue(actual.get(name), "hilang")} |`);
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    expected: [...expected].sort(),
    actual: Object.fromEntries(actual),
    summary: [
      "## Pemeriksaan status wajib PR",
      "",
      "| Pekerjaan | Hasil |",
      "| --- | --- |",
      ...table,
      "",
    ].join("\n"),
  };
}

function main(): void {
  const args = process.argv.slice(2);
  let needsFile: string | null = null;
  let selectionFile: string | null = null;
  let resultsFile: string | null = null;
  let expectedJobsFile: string | null = null;
  let mode = "pr";
  let requireSecurity = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--needs") needsFile = args[++index] ?? null;
    else if (args[index] === "--selection") selectionFile = args[++index] ?? null;
    else if (args[index] === "--results") resultsFile = args[++index] ?? null;
    else if (args[index] === "--expected-jobs") expectedJobsFile = args[++index] ?? null;
    else if (args[index] === "--mode") mode = args[++index] ?? "pr";
    else if (args[index] === "--require-security") requireSecurity = true;
    else throw new Error(`Argumen tidak dikenal: ${String(args[index])}`);
  }
  const selection = readJson(process.env["CI_SELECTION"], selectionFile, null);
  const needs = readJson(process.env["NEEDS_JSON"], needsFile, null);
  const jobResults = readJson(process.env["JOB_RESULTS_JSON"], resultsFile, null);
  if (expectedJobsFile && !existsSync(expectedJobsFile)) {
    throw new Error(`Berkas inventaris pekerjaan wajib tidak ditemukan: ${expectedJobsFile}`);
  }
  const expectedJobs = readJson(process.env["EXPECTED_JOBS_JSON"], expectedJobsFile, undefined);
  const result = verifyRequiredJobs({
    selection: selection ?? readJson(process.env["SELECTION_JSON"], null, null),
    needs,
    jobResults,
    mode,
    requireSecurity,
    expectedJobs: expectedJobs === undefined ? undefined : expectedJobs,
  });
  process.stdout.write(`${result.summary}\n`);
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) {
    appendFileSync(summaryFile, `${result.summary}\n`);
  }
  for (const error of result.errors) console.error(error);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
