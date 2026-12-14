#!/usr/bin/env node
/**
 * Integrity check for evidence: JSON/NDJSON parseability and relative Markdown
 * links inside the knowledge evidence tree and the pilot quality metadata.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

const roots = process.argv.slice(2);
const targets =
  roots.length > 0
    ? roots.map((item) => resolve(item))
    : [resolve("docs/evidence/knowledge"), resolve("docs/quality")];

const files = [];
function walk(path) {
  const stats = statSync(path);
  if (stats.isDirectory()) {
    for (const entry of readdirSync(path)) walk(resolve(path, entry));
  } else {
    files.push(path);
  }
}
for (const target of targets) {
  if (existsSync(target)) walk(target);
}

const problems = [];
for (const file of files) {
  const extension = extname(file).toLowerCase();
  const text = readFileSync(file, "utf8");
  if (extension === ".json") {
    try {
      JSON.parse(text);
    } catch (error) {
      problems.push(`${file}: invalid JSON (${error.message})`);
    }
  } else if (extension === ".ndjson") {
    text
      .split("\n")
      .filter((line) => line.trim())
      .forEach((line, index) => {
        try {
          JSON.parse(line);
        } catch (error) {
          problems.push(`${file}:${index + 1}: invalid NDJSON (${error.message})`);
        }
      });
  } else if (extension === ".md") {
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1];
      if (
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("#")
      ) {
        continue;
      }
      const withoutAnchor = target.split("#")[0];
      if (!withoutAnchor) continue;
      const resolved = resolve(dirname(file), decodeURI(withoutAnchor));
      if (!existsSync(resolved)) {
        problems.push(`${file}: missing link target ${target}`);
      }
    }
  }
}

console.log(
  JSON.stringify(
    {
      files: files.length,
      json: files.filter((file) => extname(file) === ".json").length,
      ndjson: files.filter((file) => extname(file) === ".ndjson").length,
      markdown: files.filter((file) => extname(file) === ".md").length,
      problems,
      ok: problems.length === 0,
    },
    null,
    2,
  ),
);
if (problems.length > 0) process.exitCode = 1;
