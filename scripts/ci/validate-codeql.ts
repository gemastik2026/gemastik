import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function scalarText(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return fallback;
}

function resultLocation(result: unknown): string {
  if (!isRecord(result)) return "unknown:0";
  const locations = isUnknownArray(result["locations"]) ? result["locations"] : [];
  const first: unknown = locations[0];
  if (!isRecord(first)) return "unknown:0";
  const location = isRecord(first["physicalLocation"]) ? first["physicalLocation"] : {};
  const artifactLocation = isRecord(location["artifactLocation"])
    ? location["artifactLocation"]
    : {};
  const region = isRecord(location["region"]) ? location["region"] : {};
  const file = stringValue(artifactLocation["uri"], "unknown");
  const startLine = region["startLine"];
  const line = typeof startLine === "number" ? startLine : 0;
  return `${file}:${String(line)}`;
}

function resultString(result: unknown, key: string, fallback: string): string {
  if (!isRecord(result)) return fallback;
  return scalarText(result[key], fallback);
}

export interface CodeqlValidationResult {
  ok: boolean;
  errors: string[];
  lines: string[];
}

export function validateCodeqlSarif(language: string, directory: string): CodeqlValidationResult {
  const errors: string[] = [];
  const lines: string[] = [];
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
    let document: unknown;
    try {
      document = JSON.parse(readFileSync(path.join(directory, file), "utf8")) as unknown;
    } catch (error) {
      errors.push(
        `${file}: JSON tidak valid (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    const runs = isRecord(document) ? document["runs"] : undefined;
    if (!isUnknownArray(runs) || runs.length === 0) {
      errors.push(`${file}: runs kosong atau tidak valid`);
      continue;
    }
    for (const [index, run] of runs.entries()) {
      totalRuns += 1;
      const runRecord = isRecord(run) ? run : {};
      const toolRecord = isRecord(runRecord["tool"]) ? runRecord["tool"] : {};
      const driverRecord = isRecord(toolRecord["driver"]) ? toolRecord["driver"] : {};
      const tool = stringValue(driverRecord["name"], "unknown");
      const results = isUnknownArray(runRecord["results"]) ? runRecord["results"] : null;
      if (results === null) {
        errors.push(`${file} run[${String(index)}]: results bukan array`);
      } else {
        totalResults += results.length;
      }
      const invocations = isUnknownArray(runRecord["invocations"]) ? runRecord["invocations"] : [];
      const statuses = invocations.map((invocation) =>
        isRecord(invocation) ? invocation["executionSuccessful"] : undefined,
      );
      if (invocations.length === 0) {
        errors.push(`${file} run[${String(index)}]: invocations kosong`);
      }
      if (statuses.some((status) => status !== true)) {
        errors.push(`${file} run[${String(index)}]: eksekusi tidak sukses (${statuses.join(",")})`);
      }
      const resultEntries = results ?? [];
      const kinds = [
        ...new Set(resultEntries.map((result) => resultString(result, "kind", "problem"))),
      ];
      const levels = [
        ...new Set(resultEntries.map((result) => resultString(result, "level", "unknown"))),
      ];
      const ruleIds = [
        ...new Set(resultEntries.map((result) => resultString(result, "ruleId", "unknown"))),
      ];
      const locations = resultEntries.map(resultLocation);
      lines.push(
        `CodeQL ${language}: file=${file} run=${String(index)} tool=${tool} execution=${statuses.length === 0 ? "missing" : statuses.every((status) => status === true) ? "success" : "failure"} results=${results === null ? "invalid" : String(results.length)} kinds=${kinds.join(",") || "-"} levels=${levels.join(",") || "-"} rules=${ruleIds.join(",") || "-"} locations=${locations.join(",") || "-"}`,
      );
      if (results !== null && results.length > 0) {
        errors.push(
          `${file} run[${String(index)}]: ${String(results.length)} temuan CodeQL pada ${language}`,
        );
      }
    }
  }
  if (totalRuns === 0) errors.push(`Tidak ada run CodeQL untuk ${language}`);
  lines.unshift(
    `CodeQL ${language}: files=${String(files.length)} runs=${String(totalRuns)} results=${String(totalResults)}`,
  );
  return { ok: errors.length === 0, errors, lines };
}

function main(): void {
  const [language, directory] = process.argv.slice(2);
  if (!language || !directory) {
    console.error("Pemakaian: node scripts/ci/validate-codeql.ts <bahasa> <direktori-sarif>");
    process.exitCode = 1;
    return;
  }
  const result = validateCodeqlSarif(language, directory);
  const output = result.lines.join("\n");
  if (output) console.log(output);
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) {
    appendFileSync(summaryFile, output + "\n");
  }
  for (const error of result.errors) console.error(`[codeql] ${error}`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
