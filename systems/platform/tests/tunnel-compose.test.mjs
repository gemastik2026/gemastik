import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const compose = YAML.parse(readFileSync(new URL("../compose.yml", import.meta.url), "utf8"));
const cloudflared = compose.services["ai-cloudflare-access"];
const tunnel = compose.services["ai-plane-tunnel"];

assert.equal(
  cloudflared.image,
  "cloudflare/cloudflared:2026.6.1@sha256:6d91c121b803126f7a5344005d17a9324788fc09d305b6e2560ec6040a7ae283",
);
assert.deepEqual(cloudflared.ports ?? [], []);
assert.deepEqual(tunnel.ports ?? [], []);
assert.match(tunnel.command.join(" "), /19621:127\.0\.0\.1:9621/);
assert.match(tunnel.command.join(" "), /11434:127\.0\.0\.1:11434/);
assert.match(tunnel.command.join(" "), /3002:127\.0\.0\.1:3002/);
assert.equal(
  compose.services["platform-web"].environment.LIGHTRAG_ADAPTER_URL,
  "http://ai-plane-tunnel:19621",
);
assert.equal(
  compose.services["platform-knowledge-worker"].environment.LIGHTRAG_ADAPTER_URL,
  "http://ai-plane-tunnel:19621",
);
assert.equal(
  compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL,
  "http://ai-plane-tunnel:3002",
);
