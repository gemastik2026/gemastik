import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  validatePreviewBootstrap,
  validatePreviewComposePolicy,
} from "../guest/preview-bootstrap.ts";

const SHA = "a".repeat(40);

function baseBootstrap(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    sessionId: 7,
    generation: 3,
    candidateSha: SHA,
    sourceRoot: "/opt/gemastik-preview/source",
    composeProject: "gemastik-preview-142-7-3",
    composeFiles: ["compose.yml", "systems/platform/compose.yml"],
    envFile: "preview.env",
    services: ["platform-web", "ppid-web"],
    readinessChecks: [
      { url: "http://127.0.0.1:3000/api/health", timeoutMs: 30_000 },
      { url: "http://ppid-web:8080/healthz", timeoutMs: 30_000 },
    ],
    readyMarker: "/run/gemastik-preview/ready.json",
  };
}

void test("bootstrap guest preview memvalidasi kontrak, sourceRoot, dan URL readiness internal", () => {
  const valid = validatePreviewBootstrap(baseBootstrap());
  assert.equal(valid.sessionId, 7);
  assert.deepEqual(valid.composeFiles, ["compose.yml", "systems/platform/compose.yml"]);
  const invalidCases: Array<[RegExp, Record<string, unknown>]> = [
    [/field tidak dikenal/, { ...baseBootstrap(), extra: true }],
    [/candidateSha/, { ...baseBootstrap(), candidateSha: "pendek" }],
    [/sourceRoot/, { ...baseBootstrap(), sourceRoot: "/tmp/source" }],
    [/composeFiles/, { ...baseBootstrap(), composeFiles: ["../compose.yml"] }],
    [/composeProject/, { ...baseBootstrap(), composeProject: "BAD PROJECT" }],
    [/Nama service bootstrap/, { ...baseBootstrap(), services: ["UPPER"] }],
    [
      /readiness/,
      {
        ...baseBootstrap(),
        readinessChecks: [{ url: "https://publik.example.com", timeoutMs: 1000 }],
      },
    ],
    [/readyMarker/, { ...baseBootstrap(), readyMarker: "/tmp/ready.json" }],
  ];
  for (const [pattern, input] of invalidCases) {
    assert.throws(() => validatePreviewBootstrap(input), pattern);
  }
});

void test("kebijakan compose guest menolak privileged, host network, docker socket, dan path produksi", () => {
  const safe = validatePreviewComposePolicy({
    services: {
      "platform-web": {
        image: "gemastik/platform-web:abc",
        environment: { APP_URL: "https://pr-142.preview.localhost:13443" },
        volumes: ["preview-data:/data"],
      },
    },
  });
  assert.equal(safe.ok, true, safe.errors.join("; "));
  const unsafe = validatePreviewComposePolicy({
    services: {
      bad: {
        privileged: true,
        network_mode: "host",
        environment: {
          HOST: "unix:///var/run/docker.sock",
          DATA: "/srv/production/db",
        },
        volumes: [
          "/var/run/docker.sock:/var/run/docker.sock",
          "/srv/production:/data",
          "/etc/gemastik-ephemeral:/keys",
        ],
      },
    },
  });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.errors.length >= 5, true);
});

void test("skrip guest preview menyediakan image builder, init, controller, dan unit systemd", () => {
  const build = readFileSync(
    fileURLToPath(new URL("../guest/build-preview-image.sh", import.meta.url)),
    "utf8",
  );
  const init = readFileSync(
    fileURLToPath(new URL("../guest/preview-guest-init.sh", import.meta.url)),
    "utf8",
  );
  const service = readFileSync(
    fileURLToPath(new URL("../guest/gemastik-preview-guest.service", import.meta.url)),
    "utf8",
  );
  assert.match(build, /preview-guest\.qcow2/);
  assert.match(build, /preview-controller\.ts/);
  assert.match(build, /preview-http-relay\.ts/);
  assert.match(build, /preview-seed\.ts/);
  assert.match(build, /preview-ai-relay\.ts/);
  assert.match(build, /compose\.preview\.yml/);
  assert.match(build, /preview-init\.sh/);
  assert.match(build, /71-gemastik-preview-ports\.rules/);
  assert.match(build, /preview-build-control/);
  assert.match(build, /buildControlChannel/);
  assert.match(build, /node-v\$\{NODE_VERSION\}-linux-x64\.tar\.xz/);
  assert.match(build, /isolation/);
  assert.match(init, /preview-platform-http/);
  assert.match(init, /preview-ppid-http/);
  assert.match(init, /BOOTSTRAP_FILE/);
  assert.match(init, /preview-http-relay\.ts/);
  assert.match(init, /virtio-gemastik-seed/);
  assert.match(init, /preview-manifest-sha256/);
  assert.match(init, /preview-seed\.ts/);
  assert.match(init, /preview-ai-relay\.ts/);
  assert.match(init, /preview-ai-http/);
  assert.match(init, /preview-build-control/);
  assert.match(init, /10\.0\.2\.100:3128/);
  assert.doesNotMatch(init, /10\.0\.2\.3/);
  const compose = readFileSync(
    fileURLToPath(new URL("../guest/compose.preview.yml", import.meta.url)),
    "utf8",
  );
  const composeOverride = readFileSync(
    fileURLToPath(new URL("../guest/compose.preview.override.yml", import.meta.url)),
    "utf8",
  );
  assert.match(compose, /systems\/ai-plane\/compose\.yml/);
  assert.match(compose, /systems\/ai-plane\/compose\.yml/);
  assert.doesNotMatch(compose, /ollama\/ollama|gpus:|device_ids/);
  assert.doesNotMatch(compose, /^services:/m);
  assert.match(composeOverride, /ollama:host-gateway/);
  assert.match(composeOverride, /!override/);
  assert.doesNotMatch(composeOverride, /ollama\/ollama|gpus:|device_ids/);
  assert.doesNotMatch(compose, /compose\.test\.yml|test-probe|mock|fixture/i);
  assert.doesNotMatch(composeOverride, /compose\.test\.yml|test-probe|mock|fixture/i);
  assert.match(service, /preview-init\.sh/);
  assert.doesNotMatch(service, /gemastik-jit/);
});
