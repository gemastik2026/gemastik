#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const skippedDirectories = new Set([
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

function collectDockerfiles(directory: string, result: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;

    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirectories.has(entry.name)) {
        collectDockerfiles(absolutePath, result);
      }
    } else if (entry.isFile() && dockerfileName.test(entry.name)) {
      result.push(path.relative(repositoryRoot, absolutePath));
    }
  }
}

const dockerfiles: string[] = [];
collectDockerfiles(repositoryRoot, dockerfiles);
dockerfiles.sort();

if (dockerfiles.length === 0) {
  console.error("No Dockerfiles found to lint.");
  process.exit(1);
}

const executable = process.env["HADOLINT"] ?? "hadolint";
const result = spawnSync(
  executable,
  ["--disable-ignore-pragma", "--failure-threshold", "style", ...dockerfiles],
  {
    cwd: repositoryRoot,
    stdio: "inherit",
  },
);

if (result.error && "code" in result.error && result.error.code === "ENOENT") {
  console.error(
    `Hadolint was not found (${executable}). Install Hadolint 2.16.1 and make it available on PATH.`,
  );
  process.exit(1);
}

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
