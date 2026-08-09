import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const serverRoot = new URL("../tailscale/server/", import.meta.url);
const compose = YAML.parse(readFileSync(new URL("compose.yml", serverRoot), "utf8"));
const server = compose.services.tailscale;
const pinned = /^tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/;
const expectedImage =
  "tailscale/tailscale:v1.96.5@sha256:dbeff02d2337344b351afac203427218c4d0a06c43fc10a865184063498472a6";

assert.equal(compose.name, "gemastik-tailscale");
assert.match(server.image, pinned);
assert.equal(server.image, expectedImage);
assert.equal(server.network_mode, "host");
assert.equal(server.restart, "unless-stopped");
assert.deepEqual(server.ports ?? [], []);
assert.deepEqual(server.cap_add ?? [], []);
assert.deepEqual(server.devices ?? [], []);
assert.equal(server.privileged ?? false, false);
assert.equal(server.environment.TS_USERSPACE, "true");
assert.equal(server.environment.TS_AUTH_ONCE, "true");
assert.equal(server.environment.TS_STATE_DIR, "/var/lib/tailscale");
assert.equal(server.environment.TS_SERVE_CONFIG, "/config/serve.json");

const serve = JSON.parse(readFileSync(new URL("config/serve.json", serverRoot), "utf8"));
assert.deepEqual(serve, {
  TCP: {
    "19621": { TCPForward: "127.0.0.1:9621" },
    "3002": { TCPForward: "127.0.0.1:3002" },
    "11434": { TCPForward: "127.0.0.1:11434" },
  },
});
assert.equal("AllowFunnel" in serve, false);
