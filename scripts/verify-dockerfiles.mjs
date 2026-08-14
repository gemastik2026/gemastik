import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

const dockerfiles = [
  "systems/platform/web/Dockerfile",
  "systems/ppid/mcp-server/Dockerfile",
  "systems/ppid/web/Dockerfile",
  "systems/ppid/api/Dockerfile",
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

    const tokens = line.replace(/^COPY\s+/i, "").split(/\s+/).filter((token) => !token.startsWith("--"));
    for (const source of tokens.slice(0, -1)) {
      if (/(^|\/)\.env($|\.)/.test(source) && !source.endsWith(".example")) {
        failures.push(`${dockerfile}:${number}: COPY must not include environment files: ${source}`);
      } else if (!fs.existsSync(path.join(root, source))) {
        failures.push(`${dockerfile}:${number}: COPY source does not exist: ${source}`);
      }
    }
  }
}

const platformWeb = path.join(root, "systems/platform/web/Dockerfile");
if (fs.existsSync(platformWeb)) {
  const content = fs.readFileSync(platformWeb, "utf8");
  if (!/AS worker/i.test(content)) failures.push("systems/platform/web/Dockerfile: missing AS worker");
  const developmentStage = content
    .slice(content.search(/FROM\s+\S+\s+AS\s+development/i))
    .split(/FROM\s+\S+\s+AS\s+builder/i, 1)[0];
  if (!/CMD\s+\["sh",\s*"-c",\s*"npm install .*&& npm run dev /i.test(developmentStage)) {
    failures.push(
      "systems/platform/web/Dockerfile: development startup must sync dependencies before starting Next.js",
    );
  }
}

for (const dockerfile of dockerfiles) {
  const fullPath = path.join(root, dockerfile);
  if (!fs.existsSync(fullPath)) continue;
  const content = fs.readFileSync(fullPath, "utf8");
  const prodIndex = content.indexOf("AS production");
  if (prodIndex === -1) continue;
  const prodContent = content.slice(prodIndex);
  if (!/USER\b/i.test(prodContent)) failures.push(`${dockerfile}: production stage missing USER`);

  const healthChecks = prodContent.match(/--interval.*curl|HEALTHCHECK|health/gi) ?? [];
  let validChecks = true;
  for (const hc of healthChecks) {
    if (/\/healthz|\/readyz|\/api\/health/.test(hc)) continue;
    if (/health/.test(hc)) {
      failures.push(`${dockerfile}: unexpected health endpoint in: ${hc.slice(0, 80)}`);
      validChecks = false;
    }
  }
}

if (failures.length) {
  for (const f of failures) console.error(f);
  process.exit(1);
}
