import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
export { verifyPpidMcpCutover } from "./verify-ppid-mcp-cutover.ts";

const ignoredDirectories = new Set([
  ".data",
  "node_modules",
  ".next",
  ".venv",
  "coverage",
  "dist",
  "build",
  ".worktrees",
  ".opencode",
  ".playwright",
  ".playwright-cli",
  ".pytest_cache",
  ".superpowers",
]);
const legacyPaths = [
  "ppid/frontend/my-app",
  "ppid/backend",
  "adapters/ppid",
  "systems/__init__.py",
  "systems/platform/mcp-runtime",
  "systems/dukcapil/web/package.json",
  "systems/dpmptsp/web/package.json",
  ...["ppid", "dukcapil", "dpmptsp"].flatMap((system) =>
    ["app/main.py", "alembic.ini", "requirements.txt", "requirements-dev.txt"].map(
      (file) => `systems/${system}/api/${file}`,
    ),
  ),
];

const manifestSchema = z.object({
  workspaces: z.array(z.string()),
});

function walk(root: string, relative = ""): string[] {
  const absolute = path.join(root, relative);
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory() && entry.name === ".git") return [child];
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) return [];
    if (entry.isDirectory()) return [child, ...walk(root, child)];
    return [child];
  });
}

export function verifyRepositoryLayout(root: string): string[] {
  const failures: string[] = [];
  const entries = walk(root);
  const gitDirectories = entries.filter((entry) => path.basename(entry) === ".git");
  if (gitDirectories.length !== 1 || gitDirectories[0] !== ".git") {
    failures.push(`expected only .git, found: ${gitDirectories.join(", ")}`);
  }
  const locks = entries.filter((entry) => path.basename(entry) === "package-lock.json");
  if (locks.length !== 1 || locks[0] !== "package-lock.json") {
    failures.push(`expected only package-lock.json, found: ${locks.join(", ")}`);
  }
  try {
    const manifest = manifestSchema.parse(
      JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    );
    for (const workspace of [
      "systems/ppid/api",
      "systems/ppid/mcp-server",
      "systems/dukcapil/api",
      "systems/dukcapil/mcp-server",
      "systems/dpmptsp/api",
      "systems/dpmptsp/mcp-server",
    ]) {
      if (!manifest.workspaces.includes(workspace)) {
        failures.push(`root manifest must include ${workspace} in workspaces`);
      }
    }
  } catch {
    failures.push("unable to read root package.json");
  }
  for (const legacy of legacyPaths) {
    if (fs.existsSync(path.join(root, legacy))) failures.push(`legacy path exists: ${legacy}`);
  }
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");
  const realEnvironments = tracked.filter(
    (file) => /(^|\/)\.env($|\.)/.test(file) && !file.endsWith(".example"),
  );
  if (realEnvironments.length)
    failures.push(`tracked environment files: ${realEnvironments.join(", ")}`);
  for (const environmentFile of [
    ".env",
    "systems/platform/.env",
    "systems/ppid/.env",
    "systems/dukcapil/.env",
    "systems/dpmptsp/.env",
  ]) {
    try {
      execFileSync("git", ["check-ignore", "--quiet", environmentFile], { cwd: root });
    } catch {
      failures.push(`environment file is not ignored: ${environmentFile}`);
    }
  }
  for (const system of ["dukcapil", "dpmptsp"]) {
    for (const part of ["api", "mcp-server", "contracts"]) {
      if (!fs.existsSync(path.join(root, "systems", system, part))) {
        failures.push(`missing ${system}/${part}`);
      }
    }
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = verifyRepositoryLayout(path.resolve(import.meta.dirname, ".."));
  if (failures.length) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
  }
}
