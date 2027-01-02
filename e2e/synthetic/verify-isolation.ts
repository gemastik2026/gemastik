import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { repoRoot } from "./config.ts";

const ignored = new Set([
  ".cache",
  ".data",
  ".git",
  ".next",
  ".playwright",
  ".playwright-cli",
  ".pytest_cache",
  ".ruff_cache",
  ".venv",
  ".worktrees",
  "coverage",
  "dist",
  "node_modules",
  "test-results",
]);

function walk(directory: string, result: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!ignored.has(entry.name)) walk(full, result);
    } else if (entry.isFile()) {
      result.push(path.relative(repoRoot(), full).replace(/\\/g, "/"));
    }
  }
}

export function verifyHarnessIsolation(root = repoRoot()): string[] {
  const errors: string[] = [];
  const dockerignoreFile = path.join(root, ".dockerignore");
  if (!existsSync(dockerignoreFile)) {
    errors.push(".dockerignore tidak ditemukan");
  } else {
    const lines = readFileSync(dockerignoreFile, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    for (const directory of ["e2e", "plans", "evidence"] as const) {
      if (!lines.some((line) => line.replace(/^\/+|\/+$/g, "") === directory)) {
        errors.push(`.dockerignore wajib mengecualikan direktori ${directory}`);
      }
      const escaped = directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const exceptionPattern = new RegExp(`(?:^|/)${escaped}(?:/|$)`);
      if (lines.some((line) => line.startsWith("!") && exceptionPattern.test(line.slice(1)))) {
        errors.push(`.dockerignore tidak boleh mengecualikan ulang direktori ${directory}`);
      }
    }
  }
  const files: string[] = [];
  walk(root, files);
  for (const relative of files) {
    const basename = path.posix.basename(relative);
    if (/^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/.test(basename)) {
      const content = readFileSync(path.join(root, relative), "utf8");
      for (const line of content.split(/\r?\n/)) {
        if (
          /^\s*COPY\s+/i.test(line) &&
          /(?:^|[\s"'/])(?:e2e|plans|evidence)(?:\/|[\s"']|$)/i.test(line)
        ) {
          errors.push(`${relative} menyalin rencana, bukti, atau harness e2e ke image`);
        }
        if (
          /^\s*COPY\s+/i.test(line) &&
          /(?:^|[\s"'/])(?:fixtures|mocks|tests?)(?:\/|[\s"']|$)/i.test(line)
        ) {
          const hasAllowedSystemTest =
            /systems\/(?:platform|ppid|dukcapil|dpmptsp)\/(?:tests?|scripts)\//.test(line);
          if (!hasAllowedSystemTest) {
            errors.push(
              `${relative} menyalin artefak pengujian/fixture/mock ke image: ${line.trim()}`,
            );
          }
        }
      }
    }
    if (/(?:^|\/)compose(?:\.[^/]+)?\.ya?ml$/.test(relative)) {
      const content = readFileSync(path.join(root, relative), "utf8");
      if (/e2e\/synthetic/i.test(content)) {
        errors.push(`${relative} mereferensikan harness e2e sintetis`);
      }
    }
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const errors = verifyHarnessIsolation();
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`${error}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("Isolasi harness E2E sintetis terverifikasi di luar image produksi.\n");
  }
}
