import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    rmSync(root, { recursive: true, force: true });
  }
});
