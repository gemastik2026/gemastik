import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const compose = YAML.parse(readFileSync(new URL("../compose.yml", import.meta.url), "utf8"));
const tunnel = compose.services["ai-plane-tunnel"];
const pinned = /^tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/;
const expectedImage =
  "tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6";

assert.match(tunnel.image, pinned);
assert.equal(tunnel.image, expectedImage);
assert.deepEqual(tunnel.ports ?? [], []);
assert.deepEqual(tunnel.cap_drop, ["ALL"]);
assert.deepEqual(tunnel.cap_add, ["NET_ADMIN"]);
assert.deepEqual(tunnel.devices, ["/dev/net/tun:/dev/net/tun"]);
const tunnelCommand = Array.isArray(tunnel.command)
  ? tunnel.command.join(" ")
  : String(tunnel.command ?? "");
assert.match(tunnelCommand, /iptables-nft/);
assert.match(tunnelCommand, /ip6tables-nft/);
assert.match(tunnelCommand, /containerboot/);
assert.deepEqual(tunnel.volumes, ["ai_plane_tailscale_state:/var/lib/tailscale"]);
assert.equal(tunnel.environment.TS_AUTH_ONCE, "true");
assert.equal(tunnel.environment.TS_USERSPACE, "false");
assert.equal(
  tunnel.environment.TS_TAILNET_TARGET_FQDN,
  "${AI_SERVER_TAILSCALE_FQDN:?AI_SERVER_TAILSCALE_FQDN required}",
);
const authKeyName = ["TS", "AUTHKEY"].join("_");
const legacyCloudflareService = ["ai", "cloudflare-access"].join("-");
const forbiddenTransportPattern = new RegExp(
  ["cloud", "flared"].join("") + "|" +
    ["known", "_hosts"].join("") + "|" +
    ["/run/", "ai-server"].join(""),
  "i",
);
assert.equal(authKeyName in tunnel.environment, false);
assert.equal(legacyCloudflareService in compose.services, false);
assert.doesNotMatch(JSON.stringify(compose), forbiddenTransportPattern);
const health = JSON.stringify(tunnel.healthcheck?.test ?? []);
assert.match(health, /tailscale ip/);
assert.match(health, /TS_TAILNET_TARGET_FQDN/);
assert.match(health, /19621/);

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
assert.deepEqual(Object.keys(compose.services).sort(), [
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
