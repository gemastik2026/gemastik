import { isProtectedQualityInput } from "./quality-protected-paths.mjs";
import { execFileSync } from "node:child_process";

const [base, candidate] = process.argv.slice(2);
if (![base, candidate].every((sha) => /^[a-f0-9]{40}$/.test(sha))) {
  throw new Error("Expected trusted base and candidate commit SHA");
}

const changes = execFileSync(
  "git",
  ["diff", "--no-renames", "--name-only", "-z", base, candidate, "--"],
  { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
)
  .split("\0")
  .filter(Boolean);
for (const file of changes.filter((file) => isProtectedQualityInput(file))) {
  console.error("Protected quality input changed", file);
  process.exitCode = 1;
}
