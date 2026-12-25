import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";

const ServiceSchema = z.object({
  environment: z.record(z.string(), z.unknown()).optional(),
  extra_hosts: z.array(z.string()).optional(),
});
const ComposeSchema = z.object({
  services: z.record(z.string(), ServiceSchema),
});
const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

type Compose = z.infer<typeof ComposeSchema>;
type ComposeService = z.infer<typeof ServiceSchema>;

function parseYaml(source: string): unknown {
  const parsed: unknown = YAML.parse(source);
  return parsed;
}

function parseJson(source: string): unknown {
  const parsed: unknown = JSON.parse(source);
  return parsed;
}

function service(compose: Compose, name: string): ComposeService {
  const value = compose.services[name];
  assert.ok(value, `Service ${name} harus ada`);
  return value;
}

function environment(compose: Compose, name: string): Record<string, unknown> {
  const value = service(compose, name).environment;
  assert.ok(value, `Service ${name} harus memiliki environment`);
  return value;
}

const compose = ComposeSchema.parse(
  parseYaml(readFileSync(new URL("../compose.yml", import.meta.url), "utf8")),
);
const devCompose = ComposeSchema.parse(
  parseYaml(readFileSync(new URL("../../../compose.dev.yml", import.meta.url), "utf8")),
);
const packageJson = PackageJsonSchema.parse(
  parseJson(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")),
);

const tunnelCommand = packageJson.scripts["ai:tunnel"];
assert.ok(typeof tunnelCommand === "string");
for (const token of [
  "ssh",
  "-N",
  "BatchMode=yes",
  "ExitOnForwardFailure=yes",
  "ServerAliveInterval=30",
  "ServerAliveCountMax=3",
  "127.0.0.1:19621:127.0.0.1:9621",
  "127.0.0.1:13002:127.0.0.1:3002",
  "127.0.0.1:21434:127.0.0.1:11434",
  "ai-server",
]) {
  assert.match(tunnelCommand, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
}

assert.equal(
  environment(compose, "platform-api")["LIGHTRAG_ADAPTER_URL"],
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  environment(compose, "platform-web")["OLLAMA_BASE_URL"],
  "${OLLAMA_BASE_URL:-http://host.docker.internal:21434}",
);
assert.equal(
  environment(compose, "platform-web")["LIGHTRAG_ADAPTER_URL"],
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  environment(compose, "platform-web")["FIRECRAWL_BASE_URL"],
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);
assert.equal(
  environment(compose, "platform-knowledge-worker")["LIGHTRAG_ADAPTER_URL"],
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  environment(compose, "platform-scraping-worker")["FIRECRAWL_BASE_URL"],
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);
for (const name of [
  "platform-api",
  "platform-web",
  "platform-knowledge-worker",
  "platform-attachment-worker",
  "platform-scraping-worker",
]) {
  assert.deepEqual(service(compose, name).extra_hosts, ["host.docker.internal:host-gateway"]);
}

assert.equal(
  environment(devCompose, "platform-web")["OLLAMA_BASE_URL"],
  "http://host.docker.internal:21434",
);
assert.equal(
  environment(devCompose, "platform-web")["LIGHTRAG_ADAPTER_URL"],
  "http://host.docker.internal:19621",
);
assert.equal(
  environment(devCompose, "platform-web")["FIRECRAWL_BASE_URL"],
  "http://host.docker.internal:13002",
);
assert.equal(
  environment(devCompose, "platform-scraping-worker")["FIRECRAWL_BASE_URL"],
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);

assert.equal(
  Object.keys(compose.services).some((name) => /vue|frontend|nginx/i.test(name)),
  false,
);
