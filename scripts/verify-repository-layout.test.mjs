import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyRepositoryLayout, verifyPpidMcpCutover } from "./verify-repository-layout.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function setupFixture(files) {
  const dir = fs.mkdtempSync(path.join(__dirname, "..", "tmp-verify-test-"));
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  for (const [filePath, content] of Object.entries(files)) {
    const full = path.join(dir, filePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "fixture"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function teardownFixture(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test("repository has one Git root, one Node lockfile, and no legacy source paths", () => {
  assert.deepEqual(verifyRepositoryLayout(path.resolve(import.meta.dirname, "..")), []);
});

test("root manifest owns the exact workspace set", async () => {
  const manifest = JSON.parse(await fs.promises.readFile(path.resolve(import.meta.dirname, "..", "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, [
    "systems/platform/web",
    "systems/ppid/mcp-server",
    "systems/ppid/web",
  ]);
});

test("verifyPpidMcpCutover reports retired Platform MCP environment name", () => {
  const dir = setupFixture({
    "package.json": JSON.stringify({ workspaces: ["systems/ppid/mcp-server"] }),
    "source.ts": "const url = process.env.PLATFORM_MCP_RUNTIME_URL;",
    "contracts/ppid-mcp-v2.json": "{}",
    "systems/ppid/contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/compose.yml": "services:\n  ppid-api:\n    image: test",
  });
  try {
    const failures = verifyPpidMcpCutover(dir);
    assert.ok(failures.some((f) => f.includes("retired Platform MCP environment name")),
      `expected retired Platform MCP env name, got: ${JSON.stringify(failures)}`);
  } finally {
    teardownFixture(dir);
  }
});

test("verifyPpidMcpCutover reports Platform Compose defines MCP server", () => {
  const dir = setupFixture({
    "package.json": JSON.stringify({ workspaces: ["systems/ppid/mcp-server"] }),
    "contracts/ppid-mcp-v2.json": "{}",
    "systems/ppid/contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/compose.yml": "services:\n  ppid-api:\n    image: test",
    "systems/platform/compose.yml": "services:\n  platform-mcp-runtime:\n    image: test",
  });
  try {
    const failures = verifyPpidMcpCutover(dir);
    assert.ok(failures.some((f) => f.includes("Platform Compose defines MCP server")),
      `expected Platform Compose defines MCP server, got: ${JSON.stringify(failures)}`);
  } finally {
    teardownFixture(dir);
  }
});

test("verifyPpidMcpCutover reports PPID MCP service receives database credential", () => {
  const dir = setupFixture({
    "package.json": JSON.stringify({ workspaces: ["systems/ppid/mcp-server"] }),
    "contracts/ppid-mcp-v2.json": "{}",
    "systems/ppid/contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/compose.yml":
      "services:\n  ppid-mcp-server:\n    environment:\n      DATABASE_URL: postgres://...",
    "systems/platform/compose.yml": "services: {}",
  });
  try {
    const failures = verifyPpidMcpCutover(dir);
    assert.ok(failures.some((f) => f.includes("PPID MCP service receives database credential")),
      `expected PPID MCP service receives database credential, got: ${JSON.stringify(failures)}`);
  } finally {
    teardownFixture(dir);
  }
});

test("verifyPpidMcpCutover reports PPID Integration contract remains root-owned", () => {
  const dir = setupFixture({
    "package.json": JSON.stringify({ workspaces: ["systems/ppid/mcp-server"] }),
    "contracts/ppid-mcp-v2.json": "{}",
    "contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/compose.yml": "services:\n  ppid-api:\n    image: test",
    "systems/platform/compose.yml": "services: {}",
  });
  try {
    const failures = verifyPpidMcpCutover(dir);
    assert.ok(failures.some((f) => f.includes("PPID Integration contract remains root-owned")),
      `expected PPID Integration contract remains root-owned, got: ${JSON.stringify(failures)}`);
  } finally {
    teardownFixture(dir);
  }
});

test("verifyPpidMcpCutover reports PPID ingress exposes Integration API", () => {
  const dir = setupFixture({
    "package.json": JSON.stringify({ workspaces: ["systems/ppid/mcp-server"] }),
    "contracts/ppid-mcp-v2.json": "{}",
    "systems/ppid/contracts/ppid-integration-v1.json": "{}",
    "systems/ppid/compose.yml": "services:\n  ppid-api:\n    image: test",
    "systems/platform/compose.yml": "services: {}",
    "systems/platform/web/.env.local": "PPID_INTEGRATION_TOKEN=secret",
  });
  try {
    const failures = verifyPpidMcpCutover(dir);
    assert.ok(failures.some((f) => f.includes("PPID ingress exposes Integration API")),
      `expected PPID ingress exposes Integration API, got: ${JSON.stringify(failures)}`);
  } finally {
    teardownFixture(dir);
  }
});
