import { existsSync, readFileSync, appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

function readJson(envValue, fileValue, fallback) {
  if (envValue) return JSON.parse(envValue);
  if (fileValue && existsSync(fileValue)) return JSON.parse(readFileSync(fileValue, "utf8"));
  return fallback;
}

export function verifyRequiredJobs({ selection, needs, jobResults }) {
  const errors = [];
  const expected = new Set(["changes", ...(selection?.jobs?.pr ?? [])]);
  if (!selection || !Array.isArray(selection.jobs?.pr)) {
    errors.push("Seleksi dampak tidak tersedia; daftar pekerjaan wajib tidak dapat dibuat");
  }
  if (selection?.fullCoverage) {
    for (const job of selection.jobs?.pr ?? []) expected.add(job);
  }
  const actual = new Map();
  if (Array.isArray(jobResults)) {
    for (const item of jobResults) {
      const name = item?.name ?? item?.job;
      if (!name) {
        errors.push("Hasil pekerjaan tanpa nama");
        continue;
      }
      if (actual.has(name)) errors.push(`Hasil pekerjaan duplikat: ${name}`);
      actual.set(name, item.result ?? item.conclusion ?? "missing");
    }
  } else if (needs && typeof needs === "object") {
    for (const [name, value] of Object.entries(needs)) {
      actual.set(name, value?.result ?? "missing");
    }
  }
  for (const name of expected) {
    if (!actual.has(name)) {
      errors.push(`Pekerjaan wajib hilang dari hasil: ${name}`);
      continue;
    }
    const result = actual.get(name);
    if (result !== "success") {
      errors.push(`Pekerjaan wajib ${name} berstatus ${result}`);
    }
  }
  for (const [name, result] of actual.entries()) {
    if (expected.has(name)) continue;
    if (result === "failure" || result === "cancelled" || result === "timed_out") {
      errors.push(`Pekerjaan ${name} gagal atau dibatalkan (${result})`);
    }
    if (result !== "skipped") {
      errors.push(`Pekerjaan tidak terduga dijalankan: ${name} (${result})`);
    }
  }
  for (const name of expected) {
    if (!["changes"].includes(name) && selection?.jobs?.pr && !selection.jobs.pr.includes(name)) {
      errors.push(`Nama pekerjaan tidak dikenal pada seleksi: ${name}`);
    }
  }
  const table = [...expected].sort().map((name) => `| ${name} | ${actual.get(name) ?? "hilang"} |`);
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

function main() {
  const args = process.argv.slice(2);
  let needsFile = null;
  let selectionFile = null;
  let resultsFile = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--needs") needsFile = args[++index];
    else if (args[index] === "--selection") selectionFile = args[++index];
    else if (args[index] === "--results") resultsFile = args[++index];
    else if (args[index] === "--require-security") continue;
    else throw new Error(`Argumen tidak dikenal: ${args[index]}`);
  }
  const selection = readJson(process.env.CI_SELECTION, selectionFile, null);
  const needs = readJson(process.env.NEEDS_JSON, needsFile, null);
  if (args.includes("--require-security")) {
    if (needs?.security?.result !== "success")
      throw new Error("Pemeriksaan keamanan PR belum lolos");
    delete needs.security;
  }
  const jobResults = readJson(process.env.JOB_RESULTS_JSON, resultsFile, null);
  const result = verifyRequiredJobs({
    selection: selection ?? readJson(process.env.SELECTION_JSON, null, null),
    needs,
    jobResults,
  });
  process.stdout.write(`${result.summary}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summary}\n`);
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
