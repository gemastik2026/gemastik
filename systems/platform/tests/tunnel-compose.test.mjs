import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const compose = YAML.parse(readFileSync(new URL("../compose.yml", import.meta.url), "utf8"));
const devCompose = YAML.parse(
  readFileSync(new URL("../../../compose.dev.yml", import.meta.url), "utf8"),
);
const packageJson = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
);

const tunnelCommand = packageJson.scripts["ai:tunnel"];
assert.equal(typeof tunnelCommand, "string");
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
  compose.services["platform-api"].environment.LIGHTRAG_ADAPTER_URL,
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  compose.services["platform-web"].environment.OLLAMA_BASE_URL,
  "${OLLAMA_BASE_URL:-http://host.docker.internal:21434}",
);
assert.equal(
  compose.services["platform-web"].environment.LIGHTRAG_ADAPTER_URL,
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  compose.services["platform-web"].environment.FIRECRAWL_BASE_URL,
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);
assert.equal(
  compose.services["platform-knowledge-worker"].environment.LIGHTRAG_ADAPTER_URL,
  "${LIGHTRAG_ADAPTER_URL:-http://host.docker.internal:19621}",
);
assert.equal(
  compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL,
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);
for (const name of [
  "platform-api",
  "platform-web",
  "platform-knowledge-worker",
  "platform-attachment-worker",
  "platform-scraping-worker",
]) {
  assert.deepEqual(compose.services[name].extra_hosts, ["host.docker.internal:host-gateway"]);
}

assert.equal(
  devCompose.services["platform-web"].environment.OLLAMA_BASE_URL,
  "http://host.docker.internal:21434",
);
assert.equal(
  devCompose.services["platform-web"].environment.LIGHTRAG_ADAPTER_URL,
  "http://host.docker.internal:19621",
);
assert.equal(
  devCompose.services["platform-web"].environment.FIRECRAWL_BASE_URL,
  "http://host.docker.internal:13002",
);
assert.equal(
  devCompose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL,
  "${FIRECRAWL_BASE_URL:-http://host.docker.internal:13002}",
);

assert.equal(
  Object.keys(compose.services).some((name) => /vue|frontend|nginx/i.test(name)),
  false,
);
