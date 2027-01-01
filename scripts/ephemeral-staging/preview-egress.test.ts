import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isPublicUnicastIp,
  parseEgressAuthority,
  resolveAllowedEgressTarget,
  startPreviewEgressControl,
  validatePreviewEgressAllowlist,
} from "./preview-egress.ts";

const ALLOWLIST = validatePreviewEgressAllowlist({
  schemaVersion: 1,
  allow: [
    { host: "registry.npmjs.org", port: 443 },
    { host: "archive.ubuntu.com", port: 80 },
  ],
});

void test("allowlist egress hanya menerima FQDN persis dan port valid", () => {
  assert.equal(ALLOWLIST.allow.length, 2);
  for (const input of [
    null,
    { schemaVersion: 2, allow: [] },
    { schemaVersion: 1, allow: [] },
    { schemaVersion: 1, allow: [{ host: "127.0.0.1", port: 443 }] },
    { schemaVersion: 1, allow: [{ host: "localhost", port: 443 }] },
    { schemaVersion: 1, allow: [{ host: "*.npmjs.org", port: 443 }] },
    { schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 0 }] },
    {
      schemaVersion: 1,
      allow: [
        { host: "registry.npmjs.org", port: 443 },
        { host: "registry.npmjs.org", port: 443 },
      ],
    },
    { schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 443 }], extra: true },
  ]) {
    assert.throws(() => validatePreviewEgressAllowlist(input));
  }
  assert.deepEqual(parseEgressAuthority("registry.npmjs.org:443"), {
    host: "registry.npmjs.org",
    port: 443,
  });
  assert.throws(() => parseEgressAuthority("127.0.0.1:443"));
  assert.throws(() => parseEgressAuthority("[::1]:443"));
  assert.throws(() => parseEgressAuthority("registry.npmjs.org"));
});

void test("wildcard Actions hanya diterima untuk profil receiver dan port 443", async () => {
  const receiverAllowed = validatePreviewEgressAllowlist(
    { schemaVersion: 1, allow: [{ host: "*.actions.githubusercontent.com", port: 443 }] },
    { allowActionsWildcard: true },
  );
  assert.equal(receiverAllowed.allow[0]?.host, "*.actions.githubusercontent.com");
  assert.throws(() =>
    validatePreviewEgressAllowlist({
      schemaVersion: 1,
      allow: [{ host: "*.actions.githubusercontent.com", port: 443 }],
    }),
  );
  assert.throws(() =>
    validatePreviewEgressAllowlist(
      { schemaVersion: 1, allow: [{ host: "*.actions.githubusercontent.com", port: 80 }] },
      { allowActionsWildcard: true },
    ),
  );
  for (const host of [
    "*.npmjs.org",
    "*.githubusercontent.com",
    "*.actions.githubusercontent.com.evil.example",
  ]) {
    assert.throws(() =>
      validatePreviewEgressAllowlist(
        { schemaVersion: 1, allow: [{ host, port: 443 }] },
        { allowActionsWildcard: true },
      ),
    );
  }
  const wildcard = validatePreviewEgressAllowlist(
    { schemaVersion: 1, allow: [{ host: "*.actions.githubusercontent.com", port: 443 }] },
    { allowActionsWildcard: true },
  );
  for (const host of [
    "run-actions-1-azure-eastus.actions.githubusercontent.com",
    "run-actions-3-azure-eastus.actions.githubusercontent.com",
    "pipelinesghubeus21.actions.githubusercontent.com",
  ]) {
    const resolved = await resolveAllowedEgressTarget({
      host,
      port: 443,
      allowlist: wildcard,
      lookup: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
    });
    assert.equal(resolved[0]?.address, "8.8.8.8");
  }
  for (const host of [
    "actions.githubusercontent.com",
    "evilactions.githubusercontent.com",
    "run-actions.actions.githubusercontent.com.evil.example",
  ]) {
    await assert.rejects(
      () =>
        resolveAllowedEgressTarget({
          host,
          port: 443,
          allowlist: wildcard,
          lookup: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
        }),
      /tidak diizinkan/,
    );
  }
  await assert.rejects(
    () =>
      resolveAllowedEgressTarget({
        host: "run-actions-3-azure-eastus.actions.githubusercontent.com",
        port: 443,
        allowlist: wildcard,
        lookup: () =>
          Promise.resolve([
            { address: "8.8.8.8", family: 4 },
            { address: "10.0.0.1", family: 4 },
          ]),
      }),
    /terlarang/,
  );
});

void test("resolver egress menolak IP publik/nonpublik, host luar allowlist, dan metadata", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.88.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPublicUnicastIp(address), false, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicUnicastIp(address), true, address);
  }
  const ok = await resolveAllowedEgressTarget({
    host: "registry.npmjs.org",
    port: 443,
    allowlist: ALLOWLIST,
    lookup: () => Promise.resolve([{ address: "104.16.1.35", family: 4 }]),
  });
  assert.equal(ok[0]?.address, "104.16.1.35");
  await assert.rejects(
    () =>
      resolveAllowedEgressTarget({
        host: "evil.example.com",
        port: 443,
        allowlist: ALLOWLIST,
        lookup: () => Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
      }),
    /tidak diizinkan/,
  );
  await assert.rejects(
    () =>
      resolveAllowedEgressTarget({
        host: "registry.npmjs.org",
        port: 443,
        allowlist: ALLOWLIST,
        lookup: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
      }),
    /terlarang/,
  );
  await assert.rejects(
    () =>
      resolveAllowedEgressTarget({
        host: "registry.npmjs.org",
        port: 443,
        allowlist: ALLOWLIST,
        lookup: () =>
          Promise.resolve([
            { address: "8.8.8.8", family: 4 },
            { address: "169.254.169.254", family: 4 },
          ]),
      }),
    /terlarang/,
  );
  await assert.rejects(
    () =>
      resolveAllowedEgressTarget({
        host: "registry.npmjs.org",
        port: 443,
        allowlist: ALLOWLIST,
        lookup: () => Promise.resolve([]),
      }),
    /kosong/,
  );
});

void test("kontrol egress menulis seal dan membalas SEALED saat BUILD_DONE", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-egress-control-"));
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\gemastik-egress-${String(process.pid)}-${String(Date.now())}`
      : path.join(root, "control.sock");
  const sealFile = path.join(root, "egress.sealed");
  const pidDir = path.join(root, "egress-pids");
  mkdirSync(pidDir, { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  assert.equal(child.pid !== undefined, true);
  const childPid = child.pid ?? 0;
  writeFileSync(
    path.join(pidDir, `${String(childPid)}-test.pid`),
    JSON.stringify({ pid: childPid, startTime: null }),
    "utf8",
  );
  const state = { receivedSealed: false };
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => {
    sockets.push(socket);
    socket.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes("SEALED")) state.receivedSealed = true;
    });
    socket.write("BUILD_DONE\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      resolve();
    });
  });
  try {
    const control = await startPreviewEgressControl({
      socketPath,
      sealFile,
      pidDir,
      readyTimeoutMs: 5000,
    });
    const deadline = Date.now() + 3000;
    while (!existsSync(sealFile) && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
    }
    assert.equal(existsSync(sealFile), true);
    await control.close();
    const responseDeadline = Date.now() + 2000;
    while (!state.receivedSealed && Date.now() < responseDeadline) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
    }
    assert.equal(state.receivedSealed, true);
    let alive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    assert.equal(alive, false);
    assert.equal(existsSync(path.join(pidDir, `${String(childPid)}-test.pid`)), false);
  } finally {
    try {
      child.kill("SIGKILL");
    } catch {
      void 0;
    }
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    rmSync(root, { recursive: true, force: true });
  }
});

void test("proxy egress terdaftar, menolak IP literal, dan patuh pada seal", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-egress-proxy-"));
  const script = fileURLToPath(new URL("./preview-egress.ts", import.meta.url));
  const allowlistFile = path.join(root, "allowlist.json");
  const sealFile = path.join(root, "egress.sealed");
  const pidDir = path.join(root, "egress-pids");
  mkdirSync(pidDir, { recursive: true });
  writeFileSync(
    allowlistFile,
    "\uFEFF" +
      JSON.stringify({ schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 443 }] }),
    "utf8",
  );
  const env = {
    ...process.env,
    GEMASTIK_EGRESS_ALLOWLIST: allowlistFile,
    GEMASTIK_EGRESS_SEAL: sealFile,
    GEMASTIK_EGRESS_PIDS: pidDir,
  };
  const run = (request: string): Promise<{ code: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        resolve({ code, stdout, stderr });
      });
      child.stdin.end(request);
    });

  const denied = await run("CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n");
  assert.match(denied.stdout, /403 Forbidden/);
  assert.match(denied.stdout, /IP literal/);
  assert.deepEqual(
    readdirSync(pidDir).filter((name) => name.endsWith(".pid")),
    [],
  );

  writeFileSync(`${sealFile}.requested`, "seal\n", "utf8");
  const sealed = await run(
    "CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: registry.npmjs.org:443\r\n\r\n",
  );
  assert.match(sealed.stdout, /403 Forbidden/);
  assert.match(sealed.stdout, /sudah dicabut/);

  rmSync(`${sealFile}.requested`, { force: true });
  const debugLog = path.join(root, "egress-proxy.log");
  writeFileSync(debugLog, "", { mode: 0o600 });
  const debugEnv = {
    ...env,
    GEMASTIK_EGRESS_DEBUG: "1",
    GEMASTIK_EGRESS_LOG: debugLog,
  };
  const deniedDebug = await new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: debugEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      resolve({ code, stdout, stderr });
    });
    child.stdin.end("CONNECT evil.example.com:443 HTTP/1.1\r\nHost: evil.example.com:443\r\n\r\n");
  });
  assert.equal(deniedDebug.stderr, "");
  assert.match(deniedDebug.stdout, /^HTTP\/1\.1 403 Forbidden/);
  assert.doesNotMatch(deniedDebug.stdout, /\[preview-egress\]/);
  assert.match(readFileSync(debugLog, "utf8"), /phase=deny target=evil\.example\.com:443/);
  if (process.platform !== "win32") {
    assert.equal(statSync(debugLog).mode & 0o777, 0o600);
  }

  const nearLimit = Buffer.alloc(256 * 1024 - 4, "x");
  writeFileSync(debugLog, nearLimit);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: debugEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.once("error", reject);
    child.once("exit", () => {
      resolve();
    });
    child.stdin.end(
      "CONNECT another.example.com:443 HTTP/1.1\r\nHost: another.example.com:443\r\n\r\n",
    );
  });
  assert.equal(statSync(debugLog).size, nearLimit.length);
  rmSync(root, { recursive: true, force: true });
});
