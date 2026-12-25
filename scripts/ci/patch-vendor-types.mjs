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
  const reduxToolkit = path.join(nodeModules, "@reduxjs", "toolkit", "dist");
  for (const name of ["index.d.mts", "index.d.ts"]) {
    candidates.add(path.join(reduxToolkit, name));
  }
  const openai = path.join(nodeModules, "@openai");
  if (!existsSync(openai)) return;
  for (const name of readdirSync(openai)) {
    const packageDir = path.join(openai, name);
    candidates.add(path.join(packageDir, "dist", "result.d.ts"));
    candidates.add(path.join(packageDir, "dist", "openaiClient.d.ts"));
    candidates.add(path.join(packageDir, "dist", "shims", "config-node.d.ts"));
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
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  const next = content
    .split("agentToolInvocation?: AgentToolInvocation;")
    .join("agentToolInvocation?: AgentToolInvocation | undefined;")
    .split("import('openai/index.mjs')")
    .join('import(\'openai/index.mjs\', { with: { "resolution-mode": "import" } })')
    .split(
      "declare global {\n    interface ImportMeta {\n        env?: Record<string, string | undefined>;\n    }\n}\n",
    )
    .join("")
    .split(
      "type OverrideThunkApiConfigs<OldConfig, NewConfig> = Id<NewConfig & Omit<OldConfig, keyof NewConfig>>;",
    )
    .join("type OverrideThunkApiConfigs<OldConfig, NewConfig> = NewConfig;")
    .split("declare class TaskAbortError implements SerializedError {")
    .join("declare class TaskAbortError {");
  if (next !== content) {
    writeFileSync(file, next);
    patched += 1;
  }
}
if (patched > 0) console.log(`Menyelaraskan ${patched} deklarasi vendor untuk strict typecheck`);

const jsxA11yAlias = path.join(root, "node_modules", "eslint-plugin-jsx-a11y");
const jsxA11yEntry = path.join(jsxA11yAlias, "lib", "index.js");
const jsxA11yManifestPath = path.join(jsxA11yAlias, "package.json");
if (existsSync(jsxA11yEntry) && existsSync(jsxA11yManifestPath)) {
  writeFileSync(
    path.join(jsxA11yAlias, "index.cjs"),
    'module.exports = require("./lib/index.js").default;\n',
  );
  const manifest = JSON.parse(readFileSync(jsxA11yManifestPath, "utf8"));
  if (manifest.main !== "index.cjs") {
    manifest.main = "index.cjs";
    writeFileSync(jsxA11yManifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }
}
