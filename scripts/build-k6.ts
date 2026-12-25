import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outdir = resolve(root, "node_modules/.cache/gemastik/k6");
const entries: Record<string, string> = {
  "knowledge-parse-load": "systems/platform/web/tests/load/knowledge-parse-load.ts",
  "lightrag-query-load": "systems/platform/web/tests/load/lightrag-query-load.ts",
  "web-scraping-load": "systems/platform/web/tests/load/web-scraping-load.ts",
  "query-load": "systems/ai-plane/tests/load/query-load.ts",
};

rmSync(outdir, { recursive: true, force: true });
await build({
  entryPoints: Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [name, resolve(root, entry)]),
  ),
  outdir,
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  external: ["k6", "k6/*"],
  logLevel: "info",
});
console.log(`Bundled ${String(Object.keys(entries).length)} k6 load tests to ${outdir}`);
