import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

const dockerfiles = [
  "systems/platform/web/Dockerfile",
  "systems/ppid/api/Dockerfile",
  "systems/ppid/mcp-server/Dockerfile",
  "systems/ppid/web/Dockerfile",
  "systems/dukcapil/api/Dockerfile",
  "systems/dukcapil/mcp-server/Dockerfile",
  "systems/dukcapil/web/Dockerfile",
  "systems/dpmptsp/api/Dockerfile",
  "systems/dpmptsp/mcp-server/Dockerfile",
  "systems/dpmptsp/web/Dockerfile",
];

const failures = [];

for (const dockerfile of dockerfiles) {
  const fullPath = path.join(root, dockerfile);
  if (!fs.existsSync(fullPath)) {
    failures.push(`missing ${dockerfile}`);
    continue;
  }
  const content = fs.readFileSync(fullPath, "utf8");
  if (!/AS development/i.test(content)) failures.push(`${dockerfile}: missing AS development`);
  if (!/AS production/i.test(content)) failures.push(`${dockerfile}: missing AS production`);

  const localCopies = content
    .split("\n")
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => /^COPY\s+/i.test(line) && !/^COPY\s+--from=/i.test(line));

  for (const { line, number } of localCopies) {
    if (/\|\||[<>]/.test(line)) {
      failures.push(`${dockerfile}:${number}: COPY does not support shell operators`);
      continue;
    }

    const tokens = line
      .replace(/^COPY\s+/i, "")
      .split(/\s+/)
      .filter((token) => !token.startsWith("--"));
    for (const source of tokens.slice(0, -1)) {
      if (/(^|\/)\.env($|\.)/.test(source) && !source.endsWith(".example")) {
        failures.push(
          `${dockerfile}:${number}: COPY must not include environment files: ${source}`,
        );
      } else if (!fs.existsSync(path.join(root, source))) {
        failures.push(`${dockerfile}:${number}: COPY source does not exist: ${source}`);
      }
    }
  }

  const prodIndex = content.indexOf("AS production");
  if (prodIndex === -1) continue;
  const prodContent = content.slice(prodIndex);
  if (!/USER\b/i.test(prodContent)) failures.push(`${dockerfile}: production stage missing USER`);
}

const platformWeb = path.join(root, "systems/platform/web/Dockerfile");
if (fs.existsSync(platformWeb)) {
  const content = fs.readFileSync(platformWeb, "utf8");
  if (!/AS worker/i.test(content) && !/AS development/i.test(content)) {
    failures.push("systems/platform/web/Dockerfile: missing a development-stage target");
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
