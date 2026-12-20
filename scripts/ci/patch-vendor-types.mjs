import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const manifest = JSON.parse(
  readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""),
);
const bases = [root, ...(manifest.workspaces ?? []).map((workspace) => path.join(root, workspace))];
const candidates = new Set();

function inspectNodeModules(nodeModules) {
  const openai = path.join(nodeModules, "@openai");
  if (!existsSync(openai)) return;
  for (const name of readdirSync(openai)) {
    const packageDir = path.join(openai, name);
    candidates.add(path.join(packageDir, "dist", "result.d.ts"));
    candidates.add(path.join(packageDir, "dist", "openaiClient.d.ts"));
    const nested = path.join(packageDir, "node_modules", "@openai");
    if (!existsSync(nested)) continue;
    for (const nestedName of readdirSync(nested)) {
      candidates.add(path.join(nested, nestedName, "dist", "openaiClient.d.ts"));
      candidates.add(path.join(nested, nestedName, "dist", "result.d.ts"));
    }
  }
}

for (const base of bases) inspectNodeModules(path.join(base, "node_modules"));
let patched = 0;
for (const file of candidates) {
  if (!existsSync(file)) continue;
  const content = readFileSync(file, "utf8");
  const next = content
    .replaceAll(
      "agentToolInvocation?: AgentToolInvocation;",
      "agentToolInvocation?: AgentToolInvocation | undefined;",
    )
    .replaceAll(
      "import('openai/index.mjs')",
      `import('openai/index.mjs', { with: { "resolution-mode": "import" } })`,
    );
  if (next !== content) {
    writeFileSync(file, next);
    patched += 1;
  }
}
if (patched > 0)
  console.log(
    `Menyelaraskan ${patched} deklarasi @openai/agents-core untuk exactOptionalPropertyTypes`,
  );
