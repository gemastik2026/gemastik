import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { parse } from "parse5";
import postcss from "postcss";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const views = [
  { name: "form", html: "form.html", exportName: "FORM_APP_HTML" },
  { name: "status", html: "status.html", exportName: "STATUS_APP_HTML" },
];

const outputs = [];
function removeGeneratedStyleMarkers(html) {
  const replacements = [];
  function walk(node) {
    if (node.tagName === "style") {
      const start = node.sourceCodeLocation.startTag.endOffset;
      const end = node.sourceCodeLocation.endTag.startOffset;
      const css = postcss.parse(html.slice(start, end));
      css.walkComments((comment) => {
        if (/^\$vite\$:\d+$/.test(comment.text)) comment.remove();
      });
      replacements.push({ start, end, value: css.toString() });
    }
    node.childNodes?.forEach(walk);
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  for (const { start, end, value } of replacements.reverse()) {
    html = html.slice(0, start) + value + html.slice(end);
  }
  return html;
}
for (const view of views) {
  await build({
    root: resolve(root, "ui"),
    configFile: false,
    plugins: [react(), viteSingleFile({ useRecommendedBuildConfig: true })],
    logLevel: "warn",
    build: {
      outDir: resolve(root, "dist/ui", view.name),
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: { input: resolve(root, "ui", view.html) },
    },
  });
  const html = removeGeneratedStyleMarkers(
    readFileSync(resolve(root, "dist/ui", view.name, view.html), "utf8"),
  );
  outputs.push({ ...view, html });
}

const body = outputs
  .map((view) => `export const ${view.exportName} = ${JSON.stringify(view.html)};\n`)
  .join("\n");
writeFileSync(resolve(root, "src/ui-generated.ts"), body);
console.log(`wrote src/ui-generated.ts (${outputs.map((view) => view.name).join(", ")})`);
