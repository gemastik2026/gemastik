import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";

const base = process.env["BASE_SHA"];
const full = ["javascript-typescript", "python", "actions", "semgrep", "zizmor", "config", "fs"];
const scans = new Set<string>(["secrets"]);
if (!base) {
  for (const scan of full) scans.add(scan);
} else {
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("SHA dasar tidak valid");
  const files = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, "HEAD"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    if (/^(?:docs\/.*|README)\.md$/i.test(file)) continue;
    if (/\.[cm]?[jt]sx?$/i.test(file)) {
      scans.add("javascript-typescript");
      scans.add("semgrep");
    } else if (/\.pyi?$/i.test(file)) {
      scans.add("python");
      scans.add("semgrep");
    } else if (/^\.github\/workflows\//.test(file)) {
      scans.add("actions");
      scans.add("zizmor");
      scans.add("config");
    } else if (/(?:Dockerfile(?:\..*)?|compose.*\.ya?ml)$/i.test(file)) {
      scans.add("config");
      scans.add("semgrep");
    } else {
      for (const scan of full) scans.add(scan);
    }
    if (/(?:package(?:-lock)?\.json|requirements[^/]*|pyproject\.toml|\.lock)$/i.test(file)) {
      scans.add("audit");
    }
  }
}
const output = process.env["GITHUB_OUTPUT"];
if (!output) throw new Error("GITHUB_OUTPUT wajib tersedia");
appendFileSync(output, "scans=" + JSON.stringify([...scans]) + "\n");
