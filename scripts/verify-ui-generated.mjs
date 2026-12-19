import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const workspace = resolve(import.meta.dirname, "../packages/mcp-apps");
const generated = resolve(workspace, "src/ui-generated.ts");
const before = readFileSync(generated);
const result = spawnSync(process.execPath, [resolve(workspace, "scripts/build-ui.mjs")], {
  cwd: workspace,
  stdio: "inherit",
});
if (result.status !== 0) process.exit(result.status ?? 1);
if (!before.equals(readFileSync(generated))) {
  console.error("Generated UI was stale. Review and include regenerated output.");
  process.exit(1);
}
console.log("Generated MCP Apps UI is current");
