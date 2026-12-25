import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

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
  "scripts/verify-repository-layout.ts",
  "scripts/verify-repository-layout.test.ts",
  "scripts/verify-ppid-mcp-cutover.ts",
  "scripts/verify-compose-paths.ts",
]);

const databaseKeyPrefixes = ["DATABASE_URL", "POSTGRES_", "SUPABASE_SECRET_KEY", "UPLOAD_DIR"];
const ppidInternalPrefixes = [
  "PPID_API_BASE_URL",
  "PPID_INTEGRATION_TOKEN",
  "PPID_API_INTERNAL_URL",
];

const manifestSchema = z.object({
  workspaces: z.array(z.string()),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function servicesOf(compose: unknown): Record<string, unknown> {
  if (!isRecord(compose)) return {};
  const services = compose["services"];
  return isRecord(services) ? services : {};
}

function serviceOf(
  services: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const service = services[name];
  return isRecord(service) ? service : undefined;
}

function environmentKeys(service: Record<string, unknown> | undefined): string[] {
  if (!service) return [];
  const environment = service["environment"];
  return isRecord(environment) ? Object.keys(environment) : [];
}

export function verifyPpidMcpCutover(root: string): string[] {
  const failures: string[] = [];

  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const active = tracked.filter((file) => {
    if (!fs.existsSync(path.join(root, file))) return false;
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

  const ppidComposePath = path.join(root, "systems", "ppid", "compose.yml");
  if (fs.existsSync(ppidComposePath)) {
    const content = fs.readFileSync(ppidComposePath, "utf8");
    const compose: unknown = parseYaml(content);
    const services = servicesOf(compose);
    const mcpSection = serviceOf(services, "ppid-mcp-server");
    if (!mcpSection) failures.push("ppid-mcp-server section not found in ppid compose");
    else {
      const serialized = JSON.stringify(mcpSection);
      for (const key of databaseKeyPrefixes) {
        if (serialized.includes(key)) {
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
    const manifest = manifestSchema.parse(
      JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    );
    if (!manifest.workspaces.includes("systems/ppid/mcp-server")) {
      failures.push("systems/ppid/mcp-server must be in root workspaces");
    }
    if (!manifest.workspaces.includes("systems/ppid/api")) {
      failures.push("systems/ppid/api must be in root workspaces");
    }
  } catch {
    failures.push("unable to read root package.json");
  }

  if (!fs.existsSync(path.join(root, "systems", "ppid", "contracts", "ppid-integration-v1.json"))) {
    failures.push("systems/ppid/contracts/ppid-integration-v1.json must exist");
  }

  return failures;
}

export function verifyComposeSecrets(
  platformPath: string,
  ppidPath: string,
  aggregatePath: string,
): string[] {
  const failures: string[] = [];

  const platform: unknown = JSON.parse(fs.readFileSync(platformPath, "utf8"));
  const ppid: unknown = JSON.parse(fs.readFileSync(ppidPath, "utf8"));
  const aggregate: unknown = JSON.parse(fs.readFileSync(aggregatePath, "utf8"));

  const platformServices = servicesOf(platform);
  const ppidServices = servicesOf(ppid);
  const aggregateServices = servicesOf(aggregate);

  const ppidMcpDatabaseKeys: string[] = [];
  for (const key of environmentKeys(serviceOf(ppidServices, "ppid-mcp-server"))) {
    for (const prefix of databaseKeyPrefixes) {
      if (key.startsWith(prefix)) ppidMcpDatabaseKeys.push(key);
    }
  }
  if (ppidMcpDatabaseKeys.length) {
    failures.push(`ppid-mcp-server has database keys: ${ppidMcpDatabaseKeys.join(", ")}`);
  }

  const platformPpidInternalKeys: string[] = [];
  for (const key of environmentKeys(serviceOf(platformServices, "platform-web"))) {
    for (const prefix of ppidInternalPrefixes) {
      if (key.startsWith(prefix)) platformPpidInternalKeys.push(key);
    }
  }
  if (platformPpidInternalKeys.length) {
    failures.push(`platform-web has PPID internal keys: ${platformPpidInternalKeys.join(", ")}`);
  }

  if (serviceOf(ppidServices, "ppid-mcp-server")?.["ports"] !== undefined) {
    failures.push("ppid-mcp-server must not expose host ports in production");
  }
  if (serviceOf(ppidServices, "ppid-api")?.["ports"] !== undefined) {
    failures.push("ppid-api must not expose host ports in production");
  }
  if (!serviceOf(ppidServices, "ppid-db")) {
    failures.push("ppid-db must be defined in production");
  }

  if (!serviceOf(aggregateServices, "platform-web")) {
    failures.push("aggregate production must include platform-web");
  }
  if (!serviceOf(aggregateServices, "ppid-mcp-server")) {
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
      console.error(
        "usage: node scripts/verify-ppid-mcp-cutover.ts --compose <platform.json> <ppid.json> <aggregate.json>",
      );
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
