import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const ai = path.join(root, "systems/ai-plane");
const files = execFileSync("git", ["ls-files", "-coz", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => /\.py[iw]?$/i.test(file))
  .map((file) => path.join(root, file));
if (!files.length) throw new Error("Inventaris Python kosong");

const checks = new Map<string, [string, ...string[]]>([
  [
    "ruff check --ignore-noqa",
    ["ruff", "check", "--no-cache", "--ignore-noqa", "--config", "ruff.toml"],
  ],
  ["ruff format --check", ["ruff", "format", "--no-cache", "--check", "--config", "ruff.toml"]],
  ["ruff format", ["ruff", "format", "--no-cache", "--config", "ruff.toml"]],
  [
    "ty check",
    [
      "ty",
      "check",
      "--config-file",
      path.join(root, "scripts/ci/ty.toml"),
      "--extra-search-path",
      ai,
      "--error-on-warning",
    ],
  ],
]);
const requested = process.argv.slice(2).join(" ");
const check = checks.get(requested);
if (!check) throw new Error("Perintah Python tidak diizinkan");
const [command, ...args] = check;
console.log(requested, files.length, "berkas Python");
const result = spawnSync(command, [...args, "--", ...files], { cwd: ai, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
