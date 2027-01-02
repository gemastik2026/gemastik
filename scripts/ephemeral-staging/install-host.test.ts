import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { installHostRelease } from "./install-host.ts";
import type { InstallHostOptions } from "./install-host.ts";
import { loadInstallationInventoryFile } from "./installation-inventory.ts";
import { isRecord, readJsonFile } from "./util.ts";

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
  writeFileSync(
    path.join(source, "scripts", "ephemeral-staging", "preview-preflight.test.ts"),
    "export {};\n",
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "relays", "gemastik-supervisor.service"),
    "[Unit]\nDescription=test\n",
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "relays", "gemastik-preview-proxy.service"),
    "[Unit]\nDescription=test\n",
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "relays", "gemastik-result-relay.service"),
    "[Unit]\nDescription=test\n",
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "relays", "gemastik-ai-reranker.service"),
    "[Unit]\nDescription=test\n",
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "relays", "gemastik-ai-mineru.service"),
    "[Unit]\nDescription=test\n",
  );
  mkdirSync(path.join(source, "infra", "ephemeral-staging", "config"), { recursive: true });
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "config", "preview-egress-allowlist.json"),
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "registry.npmjs.org", port: 443 }] }),
  );
  writeFileSync(
    path.join(source, "infra", "ephemeral-staging", "config", "receiver-egress-allowlist.json"),
    JSON.stringify({ schemaVersion: 1, allow: [{ host: "api.github.com", port: 443 }] }),
  );
  writeFileSync(path.join(source, ".env"), "SECRET=jangan-disalin\n");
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

void test("installer menyiapkan rilis nonaktif, direktori privat, konfigurasi user, dan symlink current", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    const xdgRuntimeDir = path.join(root, "run");
    const xdgConfigHome = path.join(home, ".config");
    mkdirSync(home, { recursive: true });
    const result = installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir,
      xdgConfigHome,
      nodeBinary: "/opt/node22.24.0/bin/node",
      now: () => new Date("2026-12-31T00:00:00Z"),
    });
    assert.equal(result.activated, false);
    assert.equal(
      existsSync(
        path.join(result.releaseDir, "lib", "scripts", "ephemeral-staging", "preview-preflight.ts"),
      ),
      true,
    );
    assert.equal(
      existsSync(
        path.join(
          result.releaseDir,
          "lib",
          "scripts",
          "ephemeral-staging",
          "preview-preflight.test.ts",
        ),
      ),
      false,
    );
    assert.equal(existsSync(path.join(result.releaseDir, "lib", ".env")), false);
    assert.equal(existsSync(result.currentLink), true);
    if (process.platform !== "win32") {
      assert.equal(
        statSync(path.join(result.layout.config, "preview-contract.json")).mode & 0o777,
        0o600,
      );
      assert.equal(statSync(result.layout.secrets.preview).mode & 0o777, 0o700);
    }
    const contract: unknown = JSON.parse(
      readFileSync(path.join(result.layout.config, "preview-contract.json"), "utf8"),
    );
    assert.ok(isRecord(contract));
    const proxy = contract["proxy"];
    assert.ok(isRecord(proxy));
    assert.equal(proxy["socketPath"], path.join(xdgRuntimeDir, "gemastik", "web.sock"));
    assert.equal(
      proxy["tlsCertFile"],
      path.join(home, ".gemastik", "secrets", "tls", "preview.crt"),
    );
    const wrapper = readFileSync(path.join(result.layout.bin, "staging-reserve"), "utf8");
    assert.match(wrapper, /SSH_ORIGINAL_COMMAND='~\/\.gemastik\/bin\/staging-reserve'/);
    assert.match(wrapper, /\/opt\/node22\.24\.0\/bin\/node/);
    assert.match(wrapper, /preview-cli\.ts|ssh-dispatcher\.ts/);
    assert.equal(
      existsSync(path.join(result.layout.systemdUser, "gemastik-supervisor.service")),
      true,
    );
    assert.equal(existsSync(path.join(home, ".gemastik", "releases", "v1", "package.json")), true);
    assert.equal(existsSync(result.layout.installationFile), true);
    const inventoryText = readFileSync(result.layout.installationFile, "utf8");
    assert.equal(inventoryText.includes("SECRET="), false);
    assert.match(inventoryText, /gemastik-workflow|preview-contract\.json/);
    assert.equal(existsSync(result.layout.journalFile(result.installationId)), true);
    assert.equal(
      path
        .relative(result.layout.installRoot, result.layout.journalFile(result.installationId))
        .startsWith(".."),
      true,
    );
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v1",
          home,
          xdgRuntimeDir,
          xdgConfigHome,
        }),
      /sudah terpasang/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer dapat mengganti current dan aktivasi hanya memanggil systemctl --user", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    const xdgRuntimeDir = path.join(root, "run");
    mkdirSync(home, { recursive: true });
    installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    const calls: string[] = [];
    const result = installTestRelease({
      sourceRoot: source,
      version: "v2",
      home,
      xdgRuntimeDir,
      nodeBinary: "/opt/node22.24.0/bin/node",
      activate: true,
      runner: (command, args) => {
        calls.push([command, ...args].join(" "));
      },
    });
    assert.equal(result.activated, true);
    assert.deepEqual(calls, [
      "systemctl --user daemon-reload",
      "systemctl --user enable gemastik-supervisor.service",
      "systemctl --user enable gemastik-preview-proxy.service",
      "systemctl --user enable gemastik-result-relay.service",
    ]);
    assert.equal(
      existsSync(path.join(home, ".gemastik", "releases", "v1", "release-manifest.json")),
      true,
    );
    assert.equal(
      existsSync(path.join(home, ".gemastik", "releases", "v2", "release-manifest.json")),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer memasang kunci workflow terbatas tanpa menghapus kunci pengguna lain", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    mkdirSync(path.join(home, ".ssh"), { recursive: true });
    writeFileSync(
      path.join(home, ".ssh", "authorized_keys"),
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl loki@laptop\n",
    );
    const key =
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl workflow@github";
    installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir: path.join(root, "run"),
      workflowPublicKey: key,
    });
    const file = path.join(home, ".ssh", "authorized_keys");
    const first = readFileSync(file, "utf8");
    assert.match(first, /loki@laptop/);
    assert.match(first, /restrict ssh-ed25519/);
    assert.match(first, /command=".*ssh-dispatcher"/);
    installTestRelease({
      sourceRoot: source,
      version: "v2",
      home,
      xdgRuntimeDir: path.join(root, "run"),
      workflowPublicKey: key,
    });
    const second = readFileSync(file, "utf8");
    assert.equal((second.match(/gemastik-workflow-dispatcher BEGIN/g) ?? []).length, 1);
    assert.equal(second, first);
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v3",
          home,
          xdgRuntimeDir: path.join(root, "run"),
          workflowPublicKey: `${key}\nssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7 evil@host`,
        }),
      /Kunci publik workflow/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer menolak rilis rusak dan current tetap menunjuk rilis lama", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-broken-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    const xdgRuntimeDir = path.join(root, "run");
    mkdirSync(home, { recursive: true });
    const first = installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir,
    });
    const previous = realpathSync(first.currentLink);
    const suiteFile = path.join(
      source,
      "infra",
      "ephemeral-staging",
      "scripts",
      "staging-suite.ts",
    );
    rmSync(suiteFile);
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v2",
          home,
          xdgRuntimeDir,
        }),
      /staging-suite|Skrip suite|hilang/,
    );
    assert.equal(realpathSync(first.currentLink), previous);
    writeFileSync(suiteFile, "// isi\n");
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v2",
          home,
          xdgRuntimeDir,
          npmRunner: () => {
            throw new Error("npm ci gagal");
          },
        }),
      /dependensi rilis gagal/,
    );
    assert.equal(realpathSync(first.currentLink), previous);
    assert.equal(existsSync(path.join(first.layout.releases, "v2")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer menolak versi dan source tidak aman", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    mkdirSync(home, { recursive: true });
    assert.throws(
      () => installTestRelease({ sourceRoot: source, version: "../x", home }),
      /Versi rilis/,
    );
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: path.join(root, "tidak-ada"),
          version: "v1",
          home,
        }),
      /source root/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer menolak env layanan dengan cacheRoot tidak cocok", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-env-cache-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    const xdgRuntimeDir = path.join(root, "run");
    mkdirSync(home, { recursive: true });
    const first = installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    const envFile = path.join(first.layout.config, "ai-plane-host.env");
    const original = readFileSync(envFile, "utf8");
    writeFileSync(
      envFile,
      original.replace(
        /GEMASTIK_CACHE_ROOT=.*/,
        `GEMASTIK_CACHE_ROOT=${JSON.stringify(path.join(root, "cache-lain"))}`,
      ),
      "utf8",
    );
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v2",
          home,
          xdgRuntimeDir,
          nodeBinary: "/opt/node22.24.0/bin/node",
        }),
      /GEMASTIK_CACHE_ROOT.*tidak cocok/,
    );
    assert.equal(existsSync(path.join(first.layout.releases, "v2")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installer memakai satu cacheRoot tepercaya dan menolak perubahan root", () => {
  const root = mkdtempSync(path.join(tmpdir(), "install-host-cache-"));
  try {
    const source = createSource(root);
    const home = path.join(root, "home");
    const cacheRoot = path.join(root, "cache-store");
    mkdirSync(home, { recursive: true });
    const result = installTestRelease({
      sourceRoot: source,
      version: "v1",
      home,
      xdgRuntimeDir: path.join(root, "run"),
      cacheRoot,
      nodeBinary: "/opt/node22.24.0/bin/node",
    });
    assert.equal(result.layout.cache, path.resolve(cacheRoot));
    assert.equal(existsSync(path.join(home, ".gemastik", "cache")), false);
    const launcher = readJsonFile(path.join(result.layout.config, "preview-launcher.json"));
    const supervisor = readJsonFile(path.join(result.layout.config, "preview-supervisor.json"));
    const broker = readJsonFile(path.join(result.layout.config, "broker.json"));
    assert.ok(isRecord(launcher));
    assert.ok(isRecord(supervisor));
    assert.ok(isRecord(broker));
    assert.equal(launcher["cacheRoot"], path.resolve(cacheRoot));
    assert.equal(supervisor["cacheRoot"], path.resolve(cacheRoot));
    assert.equal(broker["cacheRoot"], path.resolve(cacheRoot));
    const aiEnv = readFileSync(path.join(result.layout.config, "ai-plane-host.env"), "utf8");
    assert.ok(
      aiEnv.split("\n").includes(`GEMASTIK_CACHE_ROOT=${JSON.stringify(result.layout.cache)}`),
    );
    const inventory = loadInstallationInventoryFile(result.layout.installationFile);
    const cacheAssets = inventory.assets.filter(
      (item) => item.kind === "directory" && item.name === "cache",
    );
    assert.equal(cacheAssets.length, 1);
    assert.equal(cacheAssets[0]?.location, path.resolve(cacheRoot));
    const oldCache = path.join(home, ".gemastik", "cache");
    mkdirSync(oldCache, { recursive: true });
    writeFileSync(
      path.join(result.layout.config, "preview-launcher.json"),
      JSON.stringify({ ...launcher, cacheRoot: oldCache }, null, 2) + "\n",
      "utf8",
    );
    assert.throws(
      () =>
        installTestRelease({
          sourceRoot: source,
          version: "v2",
          home,
          xdgRuntimeDir: path.join(root, "run"),
          cacheRoot,
          nodeBinary: "/opt/node22.24.0/bin/node",
        }),
      /tidak cocok|tidak tepercaya/,
    );
    assert.equal(existsSync(path.join(result.layout.releases, "v2")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
