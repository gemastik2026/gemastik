import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  cacheRootMigrationStatus,
  migrateCacheRoot,
  rollbackCacheRootMigration,
} from "./cache-root-migration.ts";
import { resolveHostLayout } from "./host-layout.ts";
import { installHostRelease } from "./install-host.ts";
import type { InstallHostOptions } from "./install-host.ts";
import {
  loadInstallationInventoryFile,
  readJournal,
  saveServerInventory,
} from "./installation-inventory.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord, isUnknownArray, readJsonFile } from "./util.ts";

function installTestRelease(options: InstallHostOptions) {
  return installHostRelease({
    ...options,
    npmRunner:
      options.npmRunner ??
      (({ libDir }) => {
        const sourceModules = path.join(options.sourceRoot, "node_modules");
        if (existsSync(sourceModules)) {
          cpSync(sourceModules, path.join(libDir, "node_modules"), {
            recursive: true,
            dereference: false,
          });
        }
      }),
  });
}

function createSource(root: string): string {
  const source = path.join(root, "source");
  mkdirSync(path.join(source, "scripts", "ephemeral-staging"), { recursive: true });
  mkdirSync(path.join(source, "infra", "ephemeral-staging", "relays"), { recursive: true });
  mkdirSync(path.join(source, "infra", "ephemeral-staging", "config"), { recursive: true });
  writeFileSync(
    path.join(source, "scripts", "ephemeral-staging", "preview-preflight.ts"),
    "export {};\n",
  );
  for (const unit of [
    "gemastik-supervisor.service",
    "gemastik-preview-proxy.service",
    "gemastik-result-relay.service",
    "gemastik-ai-reranker.service",
    "gemastik-ai-mineru.service",
  ]) {
    const content =
      unit === "gemastik-supervisor.service"
        ? readFileSync(
            new URL(`../../infra/ephemeral-staging/relays/${unit}`, import.meta.url),
            "utf8",
          )
        : "[Unit]\nDescription=test\n";
    writeFileSync(path.join(source, "infra", "ephemeral-staging", "relays", unit), content);
  }
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "config", "preview-egress-allowlist.json"),
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 443 }] }),
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "config", "receiver-egress-allowlist.json"),
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "api.github.com", port: 443 }] }),
  );
  for (const relative of [
    "infra/ephemeral-staging/scripts/staging-suite.ts",
    "scripts/ci/build-plan.ts",
    "scripts/ci/build-cache-inputs.ts",
    "scripts/ci/build-image.ts",
    "scripts/ci/inspect-image.ts",
    "scripts/ci/trivy-policy.ts",
    "scripts/ci/strict.ts",
    "scripts/ci/run-ai-plane.ts",
    "scripts/ephemeral-staging/cache.ts",
    "scripts/ephemeral-staging/oci-build-cache.ts",
    "scripts/ephemeral-staging/util.ts",
    "e2e/synthetic/run.ts",
    "systems/ai-plane/release/verify-runtime-models.py",
  ]) {
    const file = path.join(source, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "// isi\n");
  }
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "config", "required-staging-checks.json"),
    JSON.stringify({ requiredChecks: [] }),
  );
  writeFileSync(
    path.join(source, "package.json"),
    JSON.stringify({ name: "source", devDependencies: { yaml: "2.9.1" } }),
  );
  writeFileSync(
    path.join(source, "package-lock.json"),
    JSON.stringify({
      name: "source",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: "source", devDependencies: { yaml: "2.9.1" } },
        "node_modules/yaml": { version: "2.9.1" },
      },
    }),
  );
  mkdirSync(path.join(source, "node_modules", "yaml", "dist"), { recursive: true });
  writeFileSync(
    path.join(source, "node_modules", "yaml", "package.json"),
    JSON.stringify({ name: "yaml", version: "2.9.1" }),
  );
  writeFileSync(
    path.join(source, "node_modules", "yaml", "dist", "index.js"),
    "module.exports={};\n",
  );
  return source;
}

interface FakeSystem {
  runner: (
    command: string,
    args: readonly string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  calls: string[];
  running: Set<string>;
  failStartOnce(service: string): void;
}

function compareDirectories(left: string, right: string): string[] {
  const differences: string[] = [];
  const leftFiles = new Map<string, Buffer>();
  const rightFiles = new Map<string, Buffer>();
  const collect = (root: string, target: Map<string, Buffer>, relative = ""): void => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const nextRelative = relative.length === 0 ? entry.name : path.join(relative, entry.name);
      if (entry.isDirectory()) collect(root, target, nextRelative);
      else
        target.set(
          nextRelative.split(path.sep).join("/"),
          readFileSync(path.join(root, nextRelative)),
        );
    }
  };
  collect(left, leftFiles);
  collect(right, rightFiles);
  for (const [name, content] of leftFiles) {
    const other = rightFiles.get(name);
    if (other === undefined || !other.equals(content)) differences.push(`>f ${name}`);
  }
  for (const name of rightFiles.keys()) {
    if (!leftFiles.has(name)) differences.push(`*deleting ${name}`);
  }
  return differences;
}

function createFakeSystem(): FakeSystem {
  const calls: string[] = [];
  const running = new Set<string>([
    "gemastik-supervisor.service",
    "gemastik-preview-proxy.service",
    "gemastik-ai-reranker.service",
    "gemastik-ai-mineru.service",
  ]);
  let failStart: string | null = null;
  return {
    calls,
    running,
    failStartOnce(service) {
      failStart = service;
    },
    runner(command, args) {
      calls.push([command, ...args].join(" "));
      if (command === "systemctl" && args[0] === "--user") {
        const action = args[1];
        const service = args[2] ?? "";
        if (action === "cat") {
          const stdout = readFileSync(
            new URL(`../../infra/ephemeral-staging/relays/${service}`, import.meta.url),
            "utf8",
          );
          return Promise.resolve({ code: 0, stdout, stderr: "" });
        }
        if (action === "is-active") {
          const active = running.has(service);
          return Promise.resolve({
            code: active ? 0 : 3,
            stdout: active ? "active\n" : "inactive\n",
            stderr: "",
          });
        }
        if (action === "daemon-reload") {
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        if (action === "stop") {
          running.delete(service);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        if (action === "start") {
          if (failStart === service) {
            failStart = null;
            return Promise.resolve({ code: 1, stdout: "", stderr: "gagal start" });
          }
          running.add(service);
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
      }
      if (command === "rsync") {
        const source = path.resolve(args[args.length - 2] ?? "");
        const target = path.resolve(args[args.length - 1] ?? "");
        const differences = compareDirectories(source, target);
        if (differences.length === 0) {
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({
          code: 23,
          stdout: `${differences.join("\n")}\n`,
          stderr: "",
        });
      }
      return Promise.resolve({ code: 1, stdout: "", stderr: "perintah tidak dikenal" });
    },
  };
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "cache-root-migration-"));
  const source = createSource(root);
  const home = path.join(root, "home");
  const runtime = path.join(root, "run");
  mkdirSync(home, { recursive: true });
  const oldCache = path.join(home, ".gemastik", "cache");
  const modelDir = path.join(oldCache, "models", "bge-reranker-v2-m3", "snapshots");
  mkdirSync(modelDir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(oldCache, "source-data.bin"), "data-sumber\n");
  writeFileSync(path.join(modelDir, "model.bin"), "model-lama\n");
  const installed = installTestRelease({
    sourceRoot: source,
    version: "v1",
    home,
    xdgRuntimeDir: runtime,
    nodeBinary: "/opt/node22.24.0/bin/node",
    now: () => new Date("2027-01-02T00:00:00Z"),
  });
  const target = path.join(root, "migrated-cache");
  cpSync(oldCache, target, { recursive: true });
  const system = createFakeSystem();
  return {
    root,
    source,
    home,
    runtime,
    oldCache,
    target,
    layout: installed.layout,
    installationId: installed.installationId,
    system,
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function snapshotFiles(files: readonly string[]): string[] {
  return files.map((file) => readFileSync(file, "utf8"));
}

void test("migrasi cache root memperbarui tiga config, env layanan, dan inventaris lalu installer menerima root kanonis", async () => {
  const ctx = setup();
  try {
    const envFile = path.join(ctx.layout.config, "ai-plane-host.env");
    writeFileSync(envFile, `${readFileSync(envFile, "utf8")}# catatan-pengguna\n`);
    const migrated = await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
      now: () => new Date("2027-01-02T01:00:00Z"),
    });
    assert.equal(migrated.ok, true);
    assert.equal(migrated.changed, true);
    assert.equal(migrated.status, "migrated");
    const backupDir = migrated.backupDir;
    assert.ok(backupDir !== null);
    assert.equal(existsSync(path.join(backupDir, "backup-manifest.json")), true);
    for (const name of ["preview-launcher.json", "preview-supervisor.json", "broker.json"]) {
      const parsed = readJsonFile(path.join(ctx.layout.config, name));
      assert.ok(isRecord(parsed));
      assert.equal(parsed["cacheRoot"], path.resolve(ctx.target));
    }
    const envText = readFileSync(envFile, "utf8");
    assert.ok(
      envText
        .split("\n")
        .includes(`GEMASTIK_CACHE_ROOT=${JSON.stringify(path.resolve(ctx.target))}`),
    );
    assert.match(envText, /# catatan-pengguna/);
    const inventory = loadInstallationInventoryFile(ctx.layout.installationFile);
    const cacheAssets = inventory.assets.filter(
      (asset) => asset.kind === "directory" && asset.name === "cache",
    );
    assert.equal(cacheAssets.length, 1);
    assert.equal(cacheAssets[0]?.location, path.resolve(ctx.target));
    const modelAssets = inventory.assets.filter((asset) => asset.kind === "model-cache");
    assert.equal(modelAssets.length, 1);
    assert.equal(
      modelAssets[0]?.location,
      path.join(path.resolve(ctx.target), "models", "bge-reranker-v2-m3"),
    );
    assert.equal(existsSync(path.join(ctx.oldCache, "source-data.bin")), true);
    assert.equal(readFileSync(path.join(ctx.target, "source-data.bin"), "utf8"), "data-sumber\n");
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);
    assert.equal(
      cacheRootMigrationStatus({
        home: ctx.home,
        xdgRuntimeDir: ctx.runtime,
      }).state?.status,
      "migrated",
    );
    const stopCalls = ctx.system.calls.filter((call) => call.includes(" stop "));
    const startCalls = ctx.system.calls.filter((call) => call.includes(" start "));
    assert.equal(stopCalls.length, 4);
    assert.equal(startCalls.length, 4);
    const firstStart = ctx.system.calls.findIndex((call) => call.includes(" start "));
    let lastStop = -1;
    for (const [index, call] of ctx.system.calls.entries()) {
      if (call.includes(" stop ")) lastStop = index;
    }
    assert.ok(lastStop >= 0 && firstStart > lastStop);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    assert.ok(ctx.system.running.has("gemastik-ai-reranker.service"));
    const journal = readJournal(ctx.layout, ctx.installationId);
    assert.ok(
      journal.some((entry) => entry.kind === "migrate-cache-root" && entry.phase === "result"),
    );

    const again = await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
    });
    assert.equal(again.changed, false);
    assert.equal(again.alreadyMigrated, true);

    const installed = installTestRelease({
      sourceRoot: ctx.source,
      version: "v2",
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      cacheRoot: ctx.target,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    assert.equal(installed.layout.cache, path.resolve(ctx.target));
    const finalInventory = loadInstallationInventoryFile(ctx.layout.installationFile);
    assert.equal(
      finalInventory.assets.filter(
        (asset) => asset.scope === "server" && asset.name === "cache" && asset.kind === "directory",
      ).length,
      1,
    );
    assert.ok(
      finalInventory.assets
        .filter((asset) => asset.kind === "model-cache")
        .every((asset) => path.resolve(asset.location).startsWith(path.resolve(ctx.target))),
    );
  } finally {
    ctx.close();
  }
});

void test("migrasi menolak host sibuk, lock asing, dan workroot kotor tanpa mengubah berkas", async () => {
  const ctx = setup();
  try {
    const files = [
      path.join(ctx.layout.config, "preview-launcher.json"),
      path.join(ctx.layout.config, "preview-supervisor.json"),
      path.join(ctx.layout.config, "broker.json"),
      path.join(ctx.layout.config, "ai-plane-host.env"),
      ctx.layout.installationFile,
    ];
    const before = snapshotFiles(files);
    const lockFile = path.join(ctx.layout.state, "host.lock");
    writeFileSync(
      lockFile,
      JSON.stringify({ schemaVersion: 1, runKey: "123-1", owner: "worker", pid: 1 }),
    );
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /Kunci host/,
    );
    assert.equal(existsSync(lockFile), true);
    assert.deepEqual(snapshotFiles(files), before);
    rmSync(lockFile);

    const previewWorkRoot = path.join(ctx.layout.runs, "previews");
    mkdirSync(previewWorkRoot, { recursive: true });
    writeFileSync(path.join(previewWorkRoot, "sisa-run"), "residu");
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /tidak kosong/,
    );
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);
    assert.deepEqual(snapshotFiles(files), before);
    rmSync(previewWorkRoot, { recursive: true, force: true });

    const queue = new PreviewQueueStore({ stateRoot: ctx.layout.state });
    try {
      queue.blockSlot(null, "uji-idle");
    } finally {
      queue.close();
    }
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /diblokir/,
    );
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.deepEqual(snapshotFiles(files), before);
  } finally {
    ctx.close();
  }
});

void test("migrasi menolak target tidak aman, target hilang, dan konfigurasi tidak konsisten", async () => {
  const ctx = setup();
  try {
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: path.join(ctx.root, "target-tidak-ada"),
          runner: ctx.system.runner,
        }),
      /tidak ditemukan/,
    );
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          uid: 1004,
          targetRoot: "/mnt/model-storage/gemastik-9999/cache",
          runner: ctx.system.runner,
        }),
      /kanonis/,
    );
    const brokerFile = path.join(ctx.layout.config, "broker.json");
    const originalBroker = readFileSync(brokerFile, "utf8");
    const broker = readJsonFile(brokerFile);
    assert.ok(isRecord(broker));
    writeFileSync(
      brokerFile,
      JSON.stringify({ ...broker, cacheRoot: path.join(ctx.root, "root-lain") }, null, 2) + "\n",
    );
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /tidak cocok/,
    );
    writeFileSync(brokerFile, originalBroker);
    const envFile = path.join(ctx.layout.config, "ai-plane-host.env");
    const originalEnv = readFileSync(envFile, "utf8");
    writeFileSync(
      envFile,
      originalEnv.replace(
        /GEMASTIK_CACHE_ROOT=.*/,
        `GEMASTIK_CACHE_ROOT=${JSON.stringify(path.join(ctx.root, "env-lain"))}`,
      ),
    );
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /tidak cocok/,
    );
    writeFileSync(envFile, originalEnv);
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
  } finally {
    ctx.close();
  }
});

void test("rollback eksplisit memulihkan berkas lama dan installer kembali menerima root lama", async () => {
  const ctx = setup();
  try {
    for (const name of ["preview-launcher.json", "preview-supervisor.json"]) {
      const file = path.join(ctx.layout.config, name);
      const config = readJsonFile(file);
      assert.ok(isRecord(config));
      delete config["cacheRoot"];
      writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
    }
    const envFile = path.join(ctx.layout.config, "ai-plane-host.env");
    const oldEnv = readFileSync(envFile, "utf8").replace(/^GEMASTIK_CACHE_ROOT=.*\n/m, "");
    writeFileSync(envFile, oldEnv);
    const files = [
      path.join(ctx.layout.config, "preview-launcher.json"),
      path.join(ctx.layout.config, "preview-supervisor.json"),
      path.join(ctx.layout.config, "broker.json"),
      path.join(ctx.layout.config, "receiver-launcher.json"),
      path.join(ctx.layout.config, "ai-plane-host.env"),
      ctx.layout.installationFile,
    ];
    const before = snapshotFiles(files);
    const migrated = await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
    });
    assert.notDeepEqual(snapshotFiles(files), before);
    const rolledBack = await rollbackCacheRootMigration({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      runner: ctx.system.runner,
    });
    assert.equal(rolledBack.changed, true);
    assert.equal(rolledBack.status, "rolled_back");
    assert.deepEqual(snapshotFiles(files), before);
    assert.equal(migrated.status, "migrated");
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    assert.equal(existsSync(path.join(ctx.oldCache, "source-data.bin")), true);
    assert.equal(readFileSync(path.join(ctx.target, "source-data.bin"), "utf8"), "data-sumber\n");
    const installed = installTestRelease({
      sourceRoot: ctx.source,
      version: "v2",
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    assert.equal(installed.layout.cache, path.resolve(ctx.oldCache));
    const noop = await rollbackCacheRootMigration({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      runner: ctx.system.runner,
    });
    assert.equal(noop.changed, false);
  } finally {
    ctx.close();
  }
});

void test("kegagalan saat menyalakan layanan memicu rollback otomatis dan melepas lock", async () => {
  const ctx = setup();
  try {
    const files = [
      path.join(ctx.layout.config, "preview-launcher.json"),
      path.join(ctx.layout.config, "preview-supervisor.json"),
      path.join(ctx.layout.config, "broker.json"),
      path.join(ctx.layout.config, "ai-plane-host.env"),
      ctx.layout.installationFile,
    ];
    const before = snapshotFiles(files);
    ctx.system.failStartOnce("gemastik-ai-reranker.service");
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /di-rollback/,
    );
    assert.deepEqual(snapshotFiles(files), before);
    const status = cacheRootMigrationStatus({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
    });
    assert.equal(status.state?.status, "rolled_back");
    assert.equal(status.lockPresent, false);
    assert.equal(status.markerPresent, false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    assert.ok(ctx.system.running.has("gemastik-ai-reranker.service"));
    const installed = installTestRelease({
      sourceRoot: ctx.source,
      version: "v2",
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    assert.equal(installed.layout.cache, path.resolve(ctx.oldCache));
  } finally {
    ctx.close();
  }
});

void test("rollback gagal mempertahankan lock pemeliharaan dan dapat dipulihkan dengan token yang sama", async () => {
  const ctx = setup();
  try {
    await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
    });
    ctx.system.failStartOnce("gemastik-supervisor.service");
    await assert.rejects(
      () =>
        rollbackCacheRootMigration({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          runner: ctx.system.runner,
        }),
      /lock pemeliharaan dipertahankan/,
    );
    const failedStatus = cacheRootMigrationStatus({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
    });
    assert.equal(failedStatus.state?.status, "rollback_failed");
    assert.equal(failedStatus.lockPresent, true);
    assert.equal(failedStatus.markerPresent, true);
    assert.equal(failedStatus.maintenance.active, true);
    const recovered = await rollbackCacheRootMigration({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      runner: ctx.system.runner,
    });
    assert.equal(recovered.changed, true);
    assert.equal(recovered.status, "rolled_back");
    const finalStatus = cacheRootMigrationStatus({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
    });
    assert.equal(finalStatus.state?.status, "rolled_back");
    assert.equal(finalStatus.lockPresent, false);
    assert.equal(finalStatus.markerPresent, false);
    assert.equal(finalStatus.maintenance.active, false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    const layout = resolveHostLayout({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
    });
    for (const name of ["preview-launcher.json", "preview-supervisor.json", "broker.json"]) {
      const parsed = readJsonFile(path.join(layout.config, name));
      assert.ok(isRecord(parsed));
      assert.equal(parsed["cacheRoot"], path.resolve(ctx.oldCache));
    }
  } finally {
    ctx.close();
  }
});

void test("migrasi mengganti unit systemd terkelola, memuat ulang daemon, dan mempertahankan layanan nonaktif", async () => {
  const ctx = setup();
  try {
    const supervisorTarget = path.join(ctx.layout.systemdUser, "gemastik-supervisor.service");
    const oldSupervisor =
      "[Unit]\nDescription=lama\n[Service]\nReadWritePaths=%h/.gemastik/cache\n";
    writeFileSync(supervisorTarget, oldSupervisor);
    ctx.system.running.delete("gemastik-preview-proxy.service");
    const migrated = await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
      now: () => new Date("2027-01-02T02:00:00Z"),
    });
    const expectedTemplate = readFileSync(
      new URL("../../infra/ephemeral-staging/relays/gemastik-supervisor.service", import.meta.url),
      "utf8",
    );
    const migratedSupervisor = readFileSync(supervisorTarget, "utf8");
    assert.equal(migratedSupervisor, expectedTemplate);
    assert.match(migratedSupervisor, /-\/mnt\/model-storage\/gemastik-%U\/cache/);
    const backupDir = migrated.backupDir;
    assert.ok(backupDir !== null);
    const manifest = readJsonFile(path.join(backupDir, "backup-manifest.json"));
    assert.ok(isRecord(manifest));
    assert.match(String(manifest["planDigest"]), /^[0-9a-f]{64}$/);
    const manifestFiles = manifest["files"];
    assert.ok(isUnknownArray(manifestFiles));
    const unitEntry = manifestFiles.find(
      (entry): entry is Record<string, unknown> =>
        isRecord(entry) && entry["target"] === path.resolve(supervisorTarget),
    );
    assert.ok(unitEntry !== undefined);
    assert.equal(unitEntry["existed"], true);
    assert.equal(
      readFileSync(path.join(backupDir, String(unitEntry["backupFile"])), "utf8"),
      oldSupervisor,
    );
    const stopCalls = ctx.system.calls.filter((call) => call.includes(" stop "));
    const startCalls = ctx.system.calls.filter((call) => call.includes(" start "));
    assert.equal(stopCalls.length, 3);
    assert.equal(startCalls.length, 3);
    assert.equal(
      startCalls.some((call) => call.includes("gemastik-preview-proxy.service")),
      false,
    );
    assert.equal(ctx.system.running.has("gemastik-preview-proxy.service"), false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    const lastStop = ctx.system.calls.reduce(
      (index, call, current) => (call.includes(" stop ") ? current : index),
      -1,
    );
    const reloadIndex = ctx.system.calls.findIndex(
      (call, index) => index > lastStop && call === "systemctl --user daemon-reload",
    );
    const firstStart = ctx.system.calls.findIndex((call) => call.includes(" start "));
    assert.ok(reloadIndex > lastStop && firstStart > reloadIndex);
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);

    const rolledBack = await rollbackCacheRootMigration({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      runner: ctx.system.runner,
    });
    assert.equal(rolledBack.status, "rolled_back");
    assert.equal(readFileSync(supervisorTarget, "utf8"), oldSupervisor);
    assert.equal(ctx.system.running.has("gemastik-preview-proxy.service"), false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
  } finally {
    ctx.close();
  }
});

void test("rollback menolak berkas stale dan backup yang tidak terikat rencana", async () => {
  const ctx = setup();
  try {
    const migrated = await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
    });
    const backupDir = migrated.backupDir;
    assert.ok(backupDir !== null);
    const brokerFile = path.join(ctx.layout.config, "broker.json");
    const migratedBroker = readFileSync(brokerFile, "utf8");
    writeFileSync(brokerFile, `${migratedBroker} \n`);
    await assert.rejects(
      () =>
        rollbackCacheRootMigration({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          runner: ctx.system.runner,
        }),
      /stale|berubah/,
    );
    assert.equal(readFileSync(brokerFile, "utf8"), `${migratedBroker} \n`);
    assert.equal(
      cacheRootMigrationStatus({ home: ctx.home, xdgRuntimeDir: ctx.runtime }).state?.status,
      "migrated",
    );
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);

    writeFileSync(brokerFile, migratedBroker);
    const manifestFile = path.join(backupDir, "backup-manifest.json");
    const manifest = readJsonFile(manifestFile);
    assert.ok(isRecord(manifest));
    writeFileSync(
      manifestFile,
      JSON.stringify({ ...manifest, planDigest: "0".repeat(64) }, null, 2) + "\n",
    );
    await assert.rejects(
      () =>
        rollbackCacheRootMigration({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          runner: ctx.system.runner,
        }),
      /rencana|tidak cocok/,
    );
    assert.equal(
      cacheRootMigrationStatus({ home: ctx.home, xdgRuntimeDir: ctx.runtime }).state?.status,
      "migrated",
    );
    assert.equal(existsSync(path.join(ctx.layout.state, "host.lock")), false);
    assert.equal(existsSync(path.join(ctx.layout.state, "maintenance.json")), false);
  } finally {
    ctx.close();
  }
});

void test("migrasi memverifikasi data target dengan rsync dry-run dan hanya memetakan aset eksklusif", async () => {
  const ctx = setup();
  try {
    const inventory = loadInstallationInventoryFile(ctx.layout.installationFile);
    const baseAsset = inventory.assets[0];
    assert.ok(baseAsset !== undefined);
    const sharedLocation = path.join(ctx.oldCache, "shared-data");
    const outsideLocation = path.join(ctx.root, "outside-exclusive");
    mkdirSync(sharedLocation, { recursive: true });
    const sharedAsset = {
      ...baseAsset,
      id: "test:shared-data",
      kind: "directory",
      name: "shared-data",
      location: sharedLocation,
      ownership: "shared" as const,
      status: "active" as const,
      checksum: null,
      sizeBytes: null,
    };
    const outsideAsset = {
      ...baseAsset,
      id: "test:outside-exclusive",
      kind: "directory",
      name: "outside-exclusive",
      location: outsideLocation,
      ownership: "project-exclusive" as const,
      status: "active" as const,
      checksum: null,
      sizeBytes: null,
    };
    saveServerInventory(ctx.layout, {
      ...inventory,
      assets: [...inventory.assets, sharedAsset, outsideAsset],
    });
    await migrateCacheRoot({
      home: ctx.home,
      xdgRuntimeDir: ctx.runtime,
      targetRoot: ctx.target,
      runner: ctx.system.runner,
    });
    const finalInventory = loadInstallationInventoryFile(ctx.layout.installationFile);
    const sharedAfter = finalInventory.assets.find((asset) => asset.id === "test:shared-data");
    assert.equal(sharedAfter?.location, sharedLocation);
    const outsideAfter = finalInventory.assets.find(
      (asset) => asset.id === "test:outside-exclusive",
    );
    assert.equal(outsideAfter?.location, outsideLocation);
    const cacheAsset = finalInventory.assets.find(
      (asset) => asset.kind === "directory" && asset.name === "cache",
    );
    assert.equal(cacheAsset?.location, path.resolve(ctx.target));
    const rsyncIndex = ctx.system.calls.findIndex((call) => call.startsWith("rsync "));
    assert.ok(rsyncIndex >= 0);
    assert.match(ctx.system.calls[rsyncIndex] ?? "", /--dry-run/);
    assert.match(ctx.system.calls[rsyncIndex] ?? "", /--hard-links/);
    assert.match(ctx.system.calls[rsyncIndex] ?? "", /--itemize-changes/);
    const lastStop = ctx.system.calls.reduce(
      (index, call, current) => (call.includes(" stop ") ? current : index),
      -1,
    );
    const firstStart = ctx.system.calls.findIndex((call) => call.includes(" start "));
    assert.ok(rsyncIndex > lastStop && firstStart > rsyncIndex);
  } finally {
    ctx.close();
  }
});

void test("migrasi menolak data target tidak identik dan tidak meninggalkan lock", async () => {
  const ctx = setup();
  try {
    const files = [
      path.join(ctx.layout.config, "preview-launcher.json"),
      path.join(ctx.layout.config, "preview-supervisor.json"),
      path.join(ctx.layout.config, "broker.json"),
      path.join(ctx.layout.config, "ai-plane-host.env"),
      ctx.layout.installationFile,
    ];
    const before = snapshotFiles(files);
    writeFileSync(path.join(ctx.target, "extra.bin"), "ekstra\n");
    await assert.rejects(
      () =>
        migrateCacheRoot({
          home: ctx.home,
          xdgRuntimeDir: ctx.runtime,
          targetRoot: ctx.target,
          runner: ctx.system.runner,
        }),
      /Data target|Verifikasi data target/,
    );
    assert.deepEqual(snapshotFiles(files), before);
    const status = cacheRootMigrationStatus({ home: ctx.home, xdgRuntimeDir: ctx.runtime });
    assert.equal(status.state?.status, "rolled_back");
    assert.equal(status.lockPresent, false);
    assert.equal(status.markerPresent, false);
    assert.ok(ctx.system.running.has("gemastik-supervisor.service"));
    assert.ok(ctx.system.running.has("gemastik-ai-reranker.service"));
  } finally {
    ctx.close();
  }
});
