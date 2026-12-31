import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  PreviewReleaseCoordinator,
  loadPreviewReleaseConfig,
  validatePreviewReleaseConfig,
} from "./preview-release.ts";
import type { PreviewReleaseConfig } from "./preview-release.ts";
import { sha256File } from "./util.ts";

interface FakeSystem {
  runner: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  calls: string[];
  running: Set<string>;
  failSupervisorStartOnce: boolean;
}

function createFakeSystem(): FakeSystem {
  const calls: string[] = [];
  const running = new Set<string>();
  const system: FakeSystem = {
    calls,
    running,
    failSupervisorStartOnce: false,
    runner(command, args) {
      calls.push([command, ...args].join(" "));
      if (command === "systemctl") {
        const userFlag = args[0] === "--user";
        const action = userFlag ? args[1] : args[0];
        const service = (userFlag ? args[2] : args[1]) ?? "";
        if (action === "stop") {
          running.delete(service);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        if (action === "start") {
          if (service === "gemastik-supervisor" && system.failSupervisorStartOnce) {
            system.failSupervisorStartOnce = false;
            return Promise.resolve({ code: 1, stdout: "", stderr: "gagal start" });
          }
          running.add(service);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
      }
      if (command === "pgrep") {
        return running.has("gemastik-supervisor")
          ? Promise.resolve({ code: 0, stdout: "4242\n", stderr: "" })
          : Promise.resolve({ code: 1, stdout: "", stderr: "" });
      }
      return Promise.resolve({ code: 1, stdout: "", stderr: "perintah tidak dikenal" });
    },
  };
  return system;
}

function setup(options: { files?: number } = {}): {
  root: string;
  configFile: string;
  config: PreviewReleaseConfig;
  bundleDir: string;
  targets: string[];
  system: FakeSystem;
  coordinator: (
    cleanup?: (config: PreviewReleaseConfig) => Promise<void>,
  ) => PreviewReleaseCoordinator;
  close: () => void;
} {
  const root = mkdtempSync(path.join(tmpdir(), "preview-release-"));
  const stateRoot = path.join(root, "state");
  const workRoot = path.join(root, "work");
  const backupRoot = path.join(root, "backup");
  const installRoot = path.join(root, "install");
  const bundleDir = path.join(root, "bundle");
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(workRoot, { recursive: true });
  mkdirSync(installRoot, { recursive: true });
  mkdirSync(bundleDir, { recursive: true });
  const configFile = path.join(root, "release-config.json");
  const rawConfig = {
    schemaVersion: 1,
    stateRoot,
    workRoot,
    backupRoot,
    releaseStateFile: path.join(root, "release-state.json"),
    allowedTargetRoots: [installRoot],
    services: {
      supervisor: "gemastik-supervisor",
      edge: ["gemastik-preview-webhook", "gemastik-preview-proxy"],
      ingress: ["cloudflared-preview"],
    },
    cleanupCommand: null,
    schedulerProcessPattern: "preview-supervisor.ts",
  };
  writeFileSync(configFile, JSON.stringify(rawConfig), "utf8");
  const config = loadPreviewReleaseConfig(configFile);
  const fileCount = options.files ?? 2;
  const targets: string[] = [];
  const files: Array<{ source: string; target: string; sha256: string }> = [];
  for (let index = 0; index < fileCount; index += 1) {
    const sourceName = `source-${String(index)}.txt`;
    const sourcePath = path.join(bundleDir, sourceName);
    writeFileSync(sourcePath, `versi-baru-${String(index)}`, "utf8");
    const target = path.join(installRoot, `target-${String(index)}.txt`);
    if (index === 0) writeFileSync(target, "versi-lama", "utf8");
    targets.push(target);
    files.push({ source: sourceName, target, sha256: sha256File(sourcePath) });
  }
  writeFileSync(
    path.join(bundleDir, "release-manifest.json"),
    JSON.stringify({ schemaVersion: 1, version: "v2", files }),
    "utf8",
  );
  const system = createFakeSystem();
  return {
    root,
    configFile,
    config,
    bundleDir,
    targets,
    system,
    coordinator: (cleanup) =>
      new PreviewReleaseCoordinator({
        config,
        runner: system.runner,
        now: () => new Date("2026-01-01T00:00:00Z"),
        cleanup,
      }),
    close: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void test("rilis terkoordinasi menutup ingress, backup, memasang satu bundle, dan memverifikasi satu scheduler", async () => {
  const ctx = setup();
  try {
    const state = await ctx.coordinator().release(ctx.bundleDir);
    assert.equal(state.status, "released");
    assert.equal(state.version, "v2");
    assert.equal(readFileSync(ctx.targets[0] ?? "", "utf8"), "versi-baru-0");
    assert.equal(readFileSync(ctx.targets[1] ?? "", "utf8"), "versi-baru-1");
    assert.equal(existsSync(state.backupDir), true);
    assert.equal(existsSync(path.join(state.backupDir, "backup-manifest.json")), true);
    assert.ok(ctx.system.running.has("gemastik-supervisor"));
    assert.ok(ctx.system.running.has("gemastik-preview-webhook"));
    assert.ok(ctx.system.running.has("gemastik-preview-proxy"));
    assert.ok(ctx.system.running.has("cloudflared-preview"));
    const stopIngress = ctx.system.calls.indexOf("systemctl --user stop cloudflared-preview");
    const stopSupervisor = ctx.system.calls.indexOf("systemctl --user stop gemastik-supervisor");
    const startSupervisor = ctx.system.calls.indexOf("systemctl --user start gemastik-supervisor");
    const startIngress = ctx.system.calls.indexOf("systemctl --user start cloudflared-preview");
    assert.ok(stopIngress >= 0 && stopIngress < stopSupervisor);
    assert.ok(stopSupervisor < startSupervisor);
    assert.ok(startSupervisor < startIngress);
    assert.equal(ctx.system.calls.filter((call) => call.startsWith("pgrep ")).length, 1);
    assert.equal(ctx.coordinator().status()?.status, "released");
  } finally {
    ctx.close();
  }
});

void test("rollback menutup ingress, memverifikasi cleanup, memulihkan berkas lama, lalu menyalakan layanan", async () => {
  const ctx = setup();
  try {
    const coordinator = ctx.coordinator();
    await coordinator.release(ctx.bundleDir);
    ctx.system.calls.length = 0;
    const state = await coordinator.rollback();
    assert.equal(state.status, "rolled_back");
    assert.equal(readFileSync(ctx.targets[0] ?? "", "utf8"), "versi-lama");
    assert.equal(existsSync(ctx.targets[1] ?? ""), false);
    assert.ok(ctx.system.running.has("gemastik-supervisor"));
    assert.ok(ctx.system.running.has("cloudflared-preview"));
    assert.equal(ctx.system.calls[0], "systemctl --user stop cloudflared-preview");
  } finally {
    ctx.close();
  }
});

void test("kegagalan start scheduler memicu rollback otomatis satu kesatuan", async () => {
  const ctx = setup();
  try {
    ctx.system.failSupervisorStartOnce = true;
    await assert.rejects(() => ctx.coordinator().release(ctx.bundleDir), /di-rollback/);
    assert.equal(readFileSync(ctx.targets[0] ?? "", "utf8"), "versi-lama");
    assert.equal(existsSync(ctx.targets[1] ?? ""), false);
    assert.equal(ctx.coordinator().status()?.status, "rolled_back");
    assert.ok(ctx.system.running.has("gemastik-supervisor"));
    assert.ok(ctx.system.running.has("cloudflared-preview"));
  } finally {
    ctx.close();
  }
});

void test("rollback diblokir bila cleanup gagal dan ingress tetap tertutup", async () => {
  const ctx = setup();
  try {
    await ctx.coordinator().release(ctx.bundleDir);
    ctx.system.calls.length = 0;
    const coordinator = ctx.coordinator(() => Promise.reject(new Error("residu VM")));
    await assert.rejects(() => coordinator.rollback(), /Rollback diblokir/);
    assert.equal(ctx.system.running.size, 0);
    assert.equal(readFileSync(ctx.targets[0] ?? "", "utf8"), "versi-baru-0");
    assert.equal(ctx.coordinator().status()?.status, "released");
  } finally {
    ctx.close();
  }
});

void test("preflight rilis gagal tertutup untuk workroot kotor dan digest bundle salah", async () => {
  const ctx = setup();
  try {
    writeFileSync(path.join(ctx.config.workRoot, "sisa-run"), "residu", "utf8");
    await assert.rejects(() => ctx.coordinator().release(ctx.bundleDir), /tidak kosong/);
    assert.equal(ctx.system.calls.length, 0);
    rmSync(path.join(ctx.config.workRoot, "sisa-run"), { force: true });
    writeFileSync(path.join(ctx.bundleDir, "source-0.txt"), "diubah", "utf8");
    await assert.rejects(() => ctx.coordinator().release(ctx.bundleDir), /Digest berkas bundle/);
    assert.equal(ctx.system.calls.length, 0);
  } finally {
    ctx.close();
  }
});

void test("validasi konfigurasi rilis menolak path, service, dan cleanup command tidak aman", () => {
  const base = {
    schemaVersion: 1,
    stateRoot: "/home/faishal/.gemastik/state",
    workRoot: "/home/faishal/.gemastik/runs/previews",
    backupRoot: "/home/faishal/.gemastik/backups/preview-release",
    releaseStateFile: "/home/faishal/.gemastik/state/release-state.json",
    allowedTargetRoots: ["/home/faishal/.gemastik/releases"],
    services: {
      supervisor: "gemastik-supervisor",
      edge: ["gemastik-preview-webhook"],
      ingress: ["cloudflared-preview"],
    },
    cleanupCommand: null,
    schedulerProcessPattern: "preview-supervisor.ts",
  };
  assert.equal(validatePreviewReleaseConfig(base).schemaVersion, 1);
  assert.throws(() => validatePreviewReleaseConfig({ ...base, workRoot: "relatif" }), /absolut/);
  assert.throws(
    () =>
      validatePreviewReleaseConfig({
        ...base,
        services: { ...base.services, supervisor: "bad service; rm" },
      }),
    /service/,
  );
  assert.throws(
    () =>
      validatePreviewReleaseConfig({
        ...base,
        cleanupCommand: ["relatif", "--cleanup"],
      }),
    /absolut/,
  );
  assert.throws(() => validatePreviewReleaseConfig({ ...base, extra: true }), /tidak dikenal/);
});
