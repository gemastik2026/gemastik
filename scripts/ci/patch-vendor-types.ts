import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function readJsonObject(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!isRecord(parsed)) throw new Error(`JSON tidak valid: ${file}`);
  return parsed;
}

const root = process.cwd();
const manifest = readJsonObject(path.join(root, "package.json"));
const workspacesRaw = manifest["workspaces"];
const workspaces = isUnknownArray(workspacesRaw)
  ? workspacesRaw.filter((workspace): workspace is string => typeof workspace === "string")
  : [];
const bases = [root, ...workspaces.map((workspace) => path.join(root, workspace))];
const candidates = new Set<string>();

function inspectNodeModules(nodeModules: string): void {
  candidates.add(path.join(nodeModules, "@types", "k6", "http", "index.d.ts"));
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
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") continue;
    throw error;
  }
  const next = content
    .split("export interface RefinedParams<RT extends ResponseType | undefined> extends Params {")
    .join(
      'export interface RefinedParams<RT extends ResponseType | undefined> extends Omit<Params, "responseType"> {',
    )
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
if (patched > 0)
  console.log(`Menyelaraskan ${String(patched)} deklarasi vendor untuk strict typecheck`);

const jsxA11yAlias = path.join(root, "node_modules", "eslint-plugin-jsx-a11y");
const jsxA11yManifestPath = path.join(jsxA11yAlias, "package.json");
try {
  const manifestData = readJsonObject(jsxA11yManifestPath);
  if (manifestData["main"] !== "index.cjs") {
    writeFileSync(
      path.join(jsxA11yAlias, "index.cjs"),
      'module.exports = require("./lib/index.js").default;\n',
    );
    manifestData["main"] = "index.cjs";
    writeFileSync(jsxA11yManifestPath, JSON.stringify(manifestData, null, 2) + "\n");
  }
} catch (error) {
  if (!isErrnoException(error) || error.code !== "ENOENT") throw error;
}
