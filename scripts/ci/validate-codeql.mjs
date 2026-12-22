import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

function resultLocation(result) {
  const location = result.locations?.[0]?.physicalLocation;
  const file = location?.artifactLocation?.uri ?? "unknown";
  const line = location?.region?.startLine ?? 0;
  return `${file}:${line}`;
}

export function validateCodeqlSarif(language, directory) {
  const errors = [];
  const lines = [];
  if (!existsSync(directory)) {
    return {
      ok: false,
      errors: [`Direktori SARIF tidak ditemukan: ${directory}`],
      lines,
    };
  }
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith(".sarif"))
    .sort();
  if (files.length === 0) {
    return {
      ok: false,
      errors: [`Tidak ada berkas SARIF untuk ${language} di ${directory}`],
      lines,
    };
  }
  let totalRuns = 0;
  let totalResults = 0;
  for (const file of files) {
    let document;
    try {
      document = JSON.parse(readFileSync(path.join(directory, file), "utf8"));
    } catch (error) {
      errors.push(`${file}: JSON tidak valid (${error instanceof Error ? error.message : error})`);
      continue;
    }
    if (!Array.isArray(document.runs) || document.runs.length === 0) {
      errors.push(`${file}: runs kosong atau tidak valid`);
      continue;
    }
    for (const [index, run] of document.runs.entries()) {
      totalRuns += 1;
      const tool = run.tool?.driver?.name ?? "unknown";
      const results = Array.isArray(run.results) ? run.results : null;
      if (results === null) {
        errors.push(`${file} run[${index}]: results bukan array`);
      } else {
        totalResults += results.length;
      }
      const invocations = Array.isArray(run.invocations) ? run.invocations : [];
      const statuses = invocations.map((invocation) => invocation.executionSuccessful);
      if (invocations.length === 0) {
        errors.push(`${file} run[${index}]: invocations kosong`);
      }
      if (statuses.some((status) => status !== true)) {
        errors.push(`${file} run[${index}]: eksekusi tidak sukses (${statuses.join(",")})`);
      }
      const kinds = [...new Set((results ?? []).map((result) => result.kind ?? "problem"))];
      const levels = [...new Set((results ?? []).map((result) => result.level ?? "unknown"))];
      const ruleIds = [...new Set((results ?? []).map((result) => result.ruleId ?? "unknown"))];
      const locations = (results ?? []).map(resultLocation);
      lines.push(
        `CodeQL ${language}: file=${file} run=${index} tool=${tool} execution=${statuses.length === 0 ? "missing" : statuses.every((status) => status === true) ? "success" : "failure"} results=${results === null ? "invalid" : results.length} kinds=${kinds.join(",") || "-"} levels=${levels.join(",") || "-"} rules=${ruleIds.join(",") || "-"} locations=${locations.join(",") || "-"}`,
      );
      if (results !== null && results.length > 0) {
        errors.push(`${file} run[${index}]: ${results.length} temuan CodeQL pada ${language}`);
      }
    }
  }
  if (totalRuns === 0) errors.push(`Tidak ada run CodeQL untuk ${language}`);
  lines.unshift(
    `CodeQL ${language}: files=${files.length} runs=${totalRuns} results=${totalResults}`,
  );
  return { ok: errors.length === 0, errors, lines };
}

function main() {
  const [language, directory] = process.argv.slice(2);
  if (!language || !directory) {
    console.error("Pemakaian: node scripts/ci/validate-codeql.mjs <bahasa> <direktori-sarif>");
    process.exitCode = 1;
    return;
  }
  const result = validateCodeqlSarif(language, directory);
  const output = result.lines.join("\n");
  if (output) console.log(output);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + "\n");
  }
  for (const error of result.errors) console.error(`[codeql] ${error}`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
