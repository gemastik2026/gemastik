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

// Task 13 topology snapshot: unchanged service set, no Vue/frontend/Nginx,
// and no published ports beyond the platform-web baseline.
const platformServices = Object.keys(compose.services)
  .filter((name) => name.startsWith("platform-") || name === "ai-plane-tunnel")
  .sort();
assert.deepEqual(platformServices, [
  "ai-plane-tunnel",
  "platform-attachment-worker",
  "platform-knowledge-worker",
  "platform-scraping-worker",
  "platform-web",
]);
assert.equal(
  platformServices.some((name) => /vue|frontend|nginx/i.test(name)),
  false,
);
const publishedPorts = Object.entries(compose.services)
  .flatMap(([name, service]) => {
    const ports = Array.isArray(service.ports) ? service.ports : [];
    return ports.map((entry) => [name, String(entry)]).filter(([, entry]) => /:\d+$/.test(entry));
  })
  .map(([name, entry]) => {
    const idx = entry.lastIndexOf(":");
    const host = idx >= 0 ? entry.slice(0, idx) : entry;
    const interpolated = host.match(/^\$\{[^}]*:-([^}]*)\}$/);
    return [name, interpolated ? interpolated[1] : host];
  });
assert.deepEqual(publishedPorts, [["platform-web", "3000"]]);
