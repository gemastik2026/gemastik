import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const skipped = new Set([
  ".cache",
  ".data",
  ".git",
  ".next",
  ".opencode",
  ".playwright",
  ".playwright-cli",
  ".ruff_cache",
  ".superpowers",
  ".venv",
  ".worktrees",
  "__pycache__",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "playwright-report",
  "test-results",
]);
const dockerfileName = /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/;

function collect(directory: string, result: string[]): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name)) collect(full, result);
    } else if (entry.isFile() && dockerfileName.test(entry.name)) {
      result.push(path.relative(root, full).replace(/\\/g, "/"));
    }
  }
}

const dockerfiles: string[] = [];
collect(root, dockerfiles);
dockerfiles.sort();
const failures: string[] = [];
for (const dockerfile of dockerfiles) {
  const content = fs.readFileSync(path.join(root, dockerfile), "utf8");
  if (!/^\s*FROM\s+/im.test(content)) failures.push(`${dockerfile}: tidak memiliki FROM`);
  const contexts = [
    root,
    path.dirname(path.join(root, dockerfile)),
    path.join(root, "systems/ai-plane"),
  ];
  const lines = content.split("\n");
  let stageName = "";
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const line = raw.trim();
    const stage = /^FROM\s+\S+(?:\s+AS\s+(\S+))?/i.exec(line);
    if (stage) {
      stageName = stage[1] ?? "";
      continue;
    }
    if (!/^COPY\s+/i.test(line) || /^COPY\s+--from=/i.test(line)) continue;
    if (/\|\||[<>]/.test(line)) {
      failures.push(`${dockerfile}:${String(index + 1)}: COPY tidak mendukung operator shell`);
      continue;
    }
    const tokens = line
      .replace(/^COPY\s+/i, "")
      .split(/\s+/)
      .filter((token) => token && !token.startsWith("--"));
    const fromStageIndex = tokens.findIndex((token) => token.startsWith("--from="));
    if (fromStageIndex >= 0) continue;
    const sources = tokens.slice(0, -1);
    for (const source of sources) {
      if (/(^|\/)\.env($|\.)/.test(source) && !source.endsWith(".example")) {
        failures.push(
          `${dockerfile}:${String(index + 1)}: COPY tidak boleh menyalin berkas environment ${source}`,
        );
        continue;
      }
      const found = contexts.some((context) => {
        const cleaned = source;
        const target = context === root ? path.join(root, cleaned) : path.join(context, cleaned);
        return fs.existsSync(target);
      });
      if (!found) {
        failures.push(`${dockerfile}:${String(index + 1)}: sumber COPY tidak ditemukan: ${source}`);
      }
      const base = path.posix.basename(source).toLowerCase();
      if (
        (stageName === "production" || stageName === "runtime") &&
        (base === "test" ||
          base === "tests" ||
          base === "fixtures" ||
          base === "mocks" ||
          /(?:\.test\.|\.spec\.)/.test(base))
      ) {
        failures.push(
          `${dockerfile}:${String(index + 1)}: tahap runtime menyalin artefak pengujian ${source}`,
        );
      }
    }
  }
  const production = /(?:^|\n)\s*FROM\s+[^\n]+\s+AS\s+(?:production|runtime)\b/im;
  const match = production.exec(content);
  if (match) {
    const rest = content.slice(match.index);
    const hasUser = /^\s*USER\s+\S+/im.test(rest);
    if (!hasUser && /FROM\s+[^\n]*(?:node:|nginx|python:)/i.test(rest)) {
      failures.push(`${dockerfile}: tahap produksi tidak menetapkan USER non-root`);
    }
  }
  if (/^\s*RUN\b[^\n]*\b(?:npm\s+(?:run\s+)?test|pytest|vitest)\b/im.test(content)) {
    const buildStages = content
      .split(/^\s*FROM\s+/im)
      .slice(1)
      .filter((stage) => !/^\S+\s+AS\s+(?:production|runtime)\b/i.test(stage.split("\n")[0] ?? ""));
    for (const stage of buildStages) {
      if (/^\s*RUN\b[^\n]*\b(?:npm\s+(?:run\s+)?test|pytest|vitest)\b/im.test(stage)) {
        failures.push(`${dockerfile}: build image menjalankan test runner`);
        break;
      }
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(
    `${String(dockerfiles.length)} Dockerfile tervalidasi: definisi salinan, tahap runtime, dan environment.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void process.exitCode;
}
