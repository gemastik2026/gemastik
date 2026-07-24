import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const retired = [
  "platform-mcp-runtime",
  "@gemastik/platform-mcp-runtime",
  "PLATFORM_MCP_RUNTIME_URL",
  "PLATFORM_MCP_INTERNAL_TOKEN",
  "MCP_RUNTIME_INTERNAL_TOKEN",
  "MCP_RUNTIME_PORT",
  "MCP_RUNTIME_REQUEST_TIMEOUT_MS",
  "MCP_RUNTIME_SHUTDOWN_GRACE_MS",
  "MCP_RUNTIME_LOG_LEVEL",
  "CONTRACTS_DIR",
];

const scannerDenyList = new Set([
  "docs/superpowers/specs",
  "docs/superpowers/plans",
  "docs/superpowers/evidence",
  "scripts/verify-repository-layout.mjs",
  "scripts/verify-repository-layout.test.mjs",
  "scripts/verify-ppid-mcp-cutover.mjs",
  "scripts/verify-compose-paths.mjs",
]);

export function verifyPpidMcpCutover(root) {
  const failures = [];

  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  const active = tracked.filter((file) => {
    for (const denied of scannerDenyList) {
      if (file.startsWith(denied) || file === denied) return false;
    }
    if (file.startsWith("docs/superpowers/")) return false;
    if (file.includes("/tests/") || file.includes("/test/")) return false;
    if (file.endsWith(".md")) return false;
    return true;
  });

  for (const file of active) {
    const content = fs.readFileSync(path.join(root, file), "utf8");
    for (const id of retired) {
      if (content.includes(id)) {
        failures.push(`retired Platform MCP environment name: ${id} found in ${file}`);
      }
    }
  }

  const platformServicesDir = path.join(root, "systems", "platform");
  const ppidServicesDir = path.join(root, "systems", "ppid");
  const composeFiles = [
    path.join(platformServicesDir, "compose.yml"),
    path.join(ppidServicesDir, "compose.yml"),
    path.join(root, "compose.yml"),
  ];

  for (const composeFile of composeFiles) {
    if (!fs.existsSync(composeFile)) continue;
    const content = fs.readFileSync(composeFile, "utf8");
    if (content.includes("platform-mcp-runtime")) {
      failures.push("Platform Compose defines MCP server");
    }
  }

  const ppidComposePath = path.join(ppidServicesDir, "compose.yml");
  if (fs.existsSync(ppidComposePath)) {
    const ppidComposeContent = fs.readFileSync(ppidComposePath, "utf8");
    const mcpSection = ppidComposeContent.match(/^\s{2}ppid-mcp-server:\s*\n(?:.*(?:\n|$))*?(?=^\s{2}[a-z]|^volumes:|\s*$)/m);
    if (!mcpSection) failures.push("ppid-mcp-server section not found in ppid compose");
    else {
      for (const key of databaseKeyPrefixes) {
        if (mcpSection[0].includes(key)) {
          failures.push("PPID MCP service receives database credential");
          break;
        }
      }
    }
  }

  if (fs.existsSync(path.join(root, "contracts", "ppid-integration-v1.json"))) {
    failures.push("PPID Integration contract remains root-owned");
  }

  for (const file of active) {
    if (file.startsWith("systems/platform/")) {
      const content = fs.readFileSync(path.join(root, file), "utf8");
      if (content.includes("PPID_API_BASE_URL")) {
        failures.push(`PPID ingress exposes Integration API: PPID_API_BASE_URL in ${file}`);
      }
      if (content.includes("PPID_INTEGRATION_TOKEN")) {
        failures.push(`PPID ingress exposes Integration API: PPID_INTEGRATION_TOKEN in ${file}`);
      }
    }
  }

  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (!manifest.workspaces.includes("systems/ppid/mcp-server")) {
      failures.push("systems/ppid/mcp-server must be in root workspaces");
    }
    if (manifest.workspaces.includes("systems/platform/mcp-runtime")) {
      failures.push("systems/platform/mcp-runtime must not be in root workspaces");
    }
  } catch { failures.push("unable to read root package.json"); }

  if (!fs.existsSync(path.join(root, "contracts", "ppid-mcp-v2.json"))) {
    failures.push("contracts/ppid-mcp-v2.json must exist");
  }
  if (!fs.existsSync(path.join(root, "systems", "ppid", "contracts", "ppid-integration-v1.json"))) {
    failures.push("systems/ppid/contracts/ppid-integration-v1.json must exist");
  }

  return failures;
}

const databaseKeyPrefixes = ["DATABASE_URL", "POSTGRES_", "SUPABASE_SECRET_KEY", "UPLOAD_DIR"];
const ppidInternalPrefixes = ["PPID_API_BASE_URL", "PPID_INTEGRATION_TOKEN", "PPID_API_INTERNAL_URL"];

export function verifyComposeSecrets(platformPath, ppidPath, aggregatePath) {
  const failures = [];

  const platform = JSON.parse(fs.readFileSync(platformPath, "utf8"));
  const ppid = JSON.parse(fs.readFileSync(ppidPath, "utf8"));
  const aggregate = JSON.parse(fs.readFileSync(aggregatePath, "utf8"));

  const ppidMcpDatabaseKeys = [];
  const mcpService = ppid.services?.["ppid-mcp-server"];
  if (mcpService?.environment) {
    for (const key of Object.keys(mcpService.environment)) {
      for (const prefix of databaseKeyPrefixes) {
        if (key.startsWith(prefix)) ppidMcpDatabaseKeys.push(key);
      }
    }
  }
  if (ppidMcpDatabaseKeys.length) {
    failures.push(`ppid-mcp-server has database keys: ${ppidMcpDatabaseKeys.join(", ")}`);
  }

  const platformPpidInternalKeys = [];
  const platformWebService = platform.services?.["platform-web"];
  if (platformWebService?.environment) {
    for (const key of Object.keys(platformWebService.environment)) {
      for (const prefix of ppidInternalPrefixes) {
        if (key.startsWith(prefix)) platformPpidInternalKeys.push(key);
      }
    }
  }
  if (platformPpidInternalKeys.length) {
    failures.push(`platform-web has PPID internal keys: ${platformPpidInternalKeys.join(", ")}`);
  }

  if (ppid.services?.["ppid-mcp-server"]?.ports !== undefined) {
    failures.push("ppid-mcp-server must not expose host ports in production");
  }
  if (ppid.services?.["ppid-api"]?.ports !== undefined) {
    failures.push("ppid-api must not expose host ports in production");
  }

  if (!aggregate.services?.["platform-web"]) {
    failures.push("aggregate production must include platform-web");
  }
  if (!aggregate.services?.["ppid-mcp-server"]) {
    failures.push("aggregate production must include ppid-mcp-server");
  }

  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg === "--compose") {
    const platformArg = process.argv[3];
    const ppidArg = process.argv[4];
    const aggregateArg = process.argv[5];
    if (!platformArg || !ppidArg || !aggregateArg) {
      console.error("usage: node scripts/verify-ppid-mcp-cutover.mjs --compose <platform.json> <ppid.json> <aggregate.json>");
      process.exitCode = 1;
    } else {
      const failures = verifyComposeSecrets(platformArg, ppidArg, aggregateArg);
      if (failures.length) {
        for (const failure of failures) console.error(failure);
        process.exitCode = 1;
      }
    }
  } else {
    const failures = verifyPpidMcpCutover(path.resolve(import.meta.dirname, ".."));
    if (failures.length) {
      for (const failure of failures) console.error(failure);
      process.exitCode = 1;
    }
  }
}
