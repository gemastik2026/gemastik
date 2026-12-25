import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import postcss from "postcss";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;

type View = {
  name: string;
  html: string;
  exportName: string;
};

type Replacement = {
  start: number;
  end: number;
  value: string;
};

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const views: readonly View[] = [
  { name: "form", html: "form.html", exportName: "FORM_APP_HTML" },
  { name: "status", html: "status.html", exportName: "STATUS_APP_HTML" },
];

function isElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node && typeof node.tagName === "string";
}

function hasChildNodes(node: HtmlNode): node is HtmlElement | DefaultTreeAdapterTypes.Document {
  return "childNodes" in node && Array.isArray(node.childNodes);
}

function removeGeneratedStyleMarkers(html: string): string {
  const replacements: Replacement[] = [];
  function walk(node: HtmlNode): void {
    if (isElement(node) && node.tagName === "style") {
      const location = node.sourceCodeLocation;
      if (!location?.startTag || !location.endTag) {
        throw new Error("Style element is missing source code location");
      }
      const start = location.startTag.endOffset;
      const end = location.endTag.startOffset;
      const css = postcss.parse(html.slice(start, end));
      css.walkComments((comment) => {
        if (/^\$vite\$:\d+$/.test(comment.text)) comment.remove();
      });
      replacements.push({ start, end, value: css.toString() });
    }
    if (hasChildNodes(node)) {
      node.childNodes.forEach(walk);
    }
  }
  walk(parse(html, { sourceCodeLocationInfo: true }));
  for (const { start, end, value } of replacements.reverse()) {
    html = html.slice(0, start) + value + html.slice(end);
  }
  return html;
}

const outputs: View[] = [];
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
