#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "ppid-compose-verify-"));

function compose(args, environment = {}) {
  const result = spawnSync("docker", ["compose", ...args], {
    cwd: root,
    encoding: "utf8",
    shell: false,
    env: { ...process.env, ...environment },
  });
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    throw new Error(`docker compose ${args.join(" ")} failed`);
  }
  return result.stdout;
}

const configurations = [
  {
    name: "platform",
    files: ["systems/platform/compose.yml"],
    env: "systems/platform/.env.example",
  },
  {
    name: "platform-dev",
    files: ["systems/platform/compose.yml", "systems/platform/compose.dev.yml"],
    env: "systems/platform/.env.example",
    development: true,
  },
  { name: "ppid", files: ["systems/ppid/compose.yml"], env: "systems/ppid/.env.example" },
  {
    name: "ppid-dev",
    files: ["systems/ppid/compose.yml", "systems/ppid/compose.dev.yml"],
    env: "systems/ppid/.env.example",
    development: true,
  },
  {
    name: "dukcapil",
    files: ["systems/dukcapil/compose.yml"],
    env: "systems/dukcapil/.env.example",
  },
  {
    name: "dukcapil-dev",
    files: ["systems/dukcapil/compose.yml", "systems/dukcapil/compose.dev.yml"],
    env: "systems/dukcapil/.env.example",
    development: true,
  },
  { name: "dpmptsp", files: ["systems/dpmptsp/compose.yml"], env: "systems/dpmptsp/.env.example" },
  {
    name: "dpmptsp-dev",
    files: ["systems/dpmptsp/compose.yml", "systems/dpmptsp/compose.dev.yml"],
    env: "systems/dpmptsp/.env.example",
    development: true,
  },
  { name: "aggregate", files: ["compose.yml"], env: ".env.example" },
  {
    name: "aggregate-dev",
    files: ["compose.yml", "compose.dev.yml"],
    env: ".env.example",
    development: true,
  },
  {
    name: "ai-plane",
    files: ["systems/ai-plane/compose.yml"],
    env: "systems/ai-plane/.env.example",
    environment: { AI_PLANE_ENV_FILE: path.join(root, "systems/ai-plane/.env.example") },
    skipPaths: true,
  },
];

const productionConfigs = new Map();

try {
  for (const configuration of configurations) {
    const args = configuration.files.flatMap((file) => ["-f", file]);
    args.push("--env-file", configuration.env);
    compose([...args, "config", "-q"], configuration.environment);

    if (!configuration.development) {
      if (configuration.skipPaths) continue;
      const json = compose([...args, "config", "--format", "json"], configuration.environment);
      const configPath = path.join(temporaryDirectory, `${configuration.name}.json`);
      fs.writeFileSync(configPath, json, "utf8");
      const verifyArgs = ["scripts/verify-compose-paths.mjs", configPath];
      const verify = spawnSync(process.execPath, verifyArgs, { cwd: root, stdio: "inherit" });
      if (verify.status !== 0) process.exitCode = 1;
      productionConfigs.set(configuration.name, configPath);
    } else {
      const json = compose([...args, "config", "--format", "json"], configuration.environment);
      const configPath = path.join(temporaryDirectory, `${configuration.name}.json`);
      fs.writeFileSync(configPath, json, "utf8");
      const verify = spawnSync(
        process.execPath,
        ["scripts/verify-compose-paths.mjs", configPath, "--development"],
        { cwd: root, stdio: "inherit" },
      );
      if (verify.status !== 0) process.exitCode = 1;
    }
  }

  const platform = productionConfigs.get("platform");
  const ppid = productionConfigs.get("ppid");
  const aggregate = productionConfigs.get("aggregate");
  if (platform && ppid && aggregate) {
    const verify = spawnSync(
      process.execPath,
      ["scripts/verify-ppid-mcp-cutover.mjs", "--compose", platform, ppid, aggregate],
      { cwd: root, stdio: "inherit" },
    );
    if (verify.status !== 0) process.exitCode = 1;
  }
  const qa = path.join(temporaryDirectory, "ai-plane");
  fs.mkdirSync(qa);
  for (const name of ["compose.yml", "compose.test.yml", "compose.firecrawl.yml"]) {
    fs.copyFileSync(path.join(root, "systems/ai-plane", name), path.join(qa, name));
  }
  fs.copyFileSync(
    path.join(root, "systems/ai-plane/tests/fixtures/compose.env"),
    path.join(qa, ".env"),
  );
  const config = JSON.parse(
    compose(
      [
        "-p",
        "quality-ai-profile",
        "-f",
        path.join(qa, "compose.yml"),
        "-f",
        path.join(qa, "compose.test.yml"),
        "--env-file",
        path.join(qa, ".env"),
        "config",
        "--format",
        "json",
      ],
      {
        AI_PLANE_HOME: path.join(qa, "home"),
        AI_PLANE_INDEX_SLOT: "qa",
        FIRECRAWL_HOST_PORT: "53002",
      },
    ),
  );
  const expectedPorts = new Map([
    ["ai-inference", "58001"],
    ["firecrawl-api", "53002"],
    ["lightrag-adapter", "59621"],
    ["lightrag-postgres", "55432"],
    ["mineru-api", "58000"],
  ]);
  for (const [name, service] of Object.entries(config.services)) {
    const ports = service.ports ?? [];
    const expected = expectedPorts.get(name);
    if (
      expected &&
      (ports.length !== 1 || ports[0].host_ip !== "127.0.0.1" || ports[0].published !== expected)
    )
      throw Error("AI Plane QA port is not isolated: " + name);
    if (!expected && ports.length) throw Error("Unexpected AI Plane QA port: " + name);
    if (expected) expectedPorts.delete(name);
  }
  if (expectedPorts.size) throw Error("Missing AI Plane QA ports");
} finally {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}
