import { execFileSync } from "node:child_process";
import { hostname } from "node:os";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  validateTrustedControllerLayout,
  validateTrustedMirrorDependencies,
} from "../../infra/ephemeral-staging/scripts/staging-suite.ts";
import { verifyPlaywrightTestPatch } from "../ci/patch-playwright-test.ts";
import { resolveHostLayout } from "./host-layout.ts";
import { validatePreviewContract } from "./preview-contract.ts";
import { loadPreviewEgressAllowlist } from "./preview-egress.ts";
import type { HostLayout } from "./host-layout.ts";
import {
  appendJournalEntry,
  createEmptyInventory,
  loadServerInventory,
  saveServerInventory,
} from "./installation-inventory.ts";
import type { InstallationAsset, InstallationInventory } from "./installation-inventory.ts";
import {
  atomicWriteFile,
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  readJsonFile,
  sha256File,
  treeSize,
} from "./util.ts";

const VERSION_PATTERN = /^[A-Za-z0-9._+-]{1,128}$/;
const SKIPPED_NAMES = new Set([
  ".git",
  "node_modules",
  ".cache",
  ".data",
  ".worktrees",
  "evidence",
  "plans",
  "test-results",
  ".playwright",
  ".playwright-cli",
  "__pycache__",
  ".env",
  ".env.local",
  ".next",
  ".turbo",
  ".venv",
  "venv",
  "coverage",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "dist",
]);
const FIXED_COMMANDS: Readonly<Record<string, string>> = {
  "ssh-dispatcher": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-reserve": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-broker": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "jit-launcher": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-cancel": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-evidence": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-finalizer": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "staging-release": "scripts/ephemeral-staging/ssh-dispatcher.ts",
  "preview-preflight": "scripts/ephemeral-staging/preview-preflight.ts",
  "preview-release": "scripts/ephemeral-staging/preview-release.ts",
  "preview-release-cleanup": "scripts/ephemeral-staging/preview-release-cleanup.ts",
  "preview-supervisor": "scripts/ephemeral-staging/preview-supervisor.ts",
  "preview-proxy": "scripts/ephemeral-staging/preview-proxy.ts",
  "install-preview-app": "infra/ephemeral-staging/provisioning/install-preview-app.ts",
  "install-verifier-app": "infra/ephemeral-staging/provisioning/install-verifier-app.ts",
  "infra-decommission": "scripts/ephemeral-staging/decommission.ts",
};
const RUNTIME_DEPENDENCIES: Readonly<Record<string, string>> = { yaml: "yaml" };
const DISPATCHER_ALIAS_COMMANDS = new Set([
  "staging-reserve",
  "staging-broker",
  "jit-launcher",
  "staging-cancel",
  "staging-evidence",
  "staging-finalizer",
  "staging-release",
]);

export interface InstallHostOptions {
  sourceRoot: string;
  version: string;
  home: string;
  xdgRuntimeDir?: string | undefined;
  xdgConfigHome?: string | undefined;
  uid?: number | undefined;
  nodeBinary?: string | undefined;
  activate?: boolean | undefined;
  workflowPublicKey?: string | undefined;
  runner?: ((command: string, args: readonly string[]) => void) | undefined;
  npmRunner?: ((input: { libDir: string; nodeBinary: string }) => void) | undefined;
  now?: (() => Date) | undefined;
}

export interface InstalledReleaseFile {
  path: string;
  sha256: string;
}

export interface InstallHostResult {
  installationId: string;
  version: string;
  releaseDir: string;
  currentLink: string;
  layout: HostLayout;
  files: InstalledReleaseFile[];
  activated: boolean;
}

function resolveInstallationIdentity(
  layout: HostLayout,
  existing: InstallationInventory | null,
  now: Date,
  version: string,
): { installationId: string; inventory: InstallationInventory } {
  if (existing !== null) return { installationId: existing.installationId, inventory: existing };
  const uid = layout.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
  const safeHost = hostname()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, 80);
  const installationId = `gemastik-${safeHost}-${String(uid)}`;
  return {
    installationId,
    inventory: createEmptyInventory({
      installationId,
      host: {
        hostname: hostname(),
        uid,
        ...(process.env["USER"] ? { user: process.env["USER"] } : {}),
      },
      createdAt: now.toISOString(),
      releaseSha: version,
    }),
  };
}

function assetForPath(input: {
  installationId: string;
  kind: string;
  scope: "server" | "laptop";
  name: string;
  location: string;
  owner: string;
  function: string;
  consumers: "nightly" | "preview" | "both" | "none";
  now: string;
  state: string;
  cleanupAction: string;
  previous: InstallationAsset | undefined;
}): InstallationAsset {
  const stat = statSync(input.location);
  const isDirectory = stat.isDirectory();
  const isSocket = stat.isSocket();
  return {
    id: `install:${input.kind}:${input.location}`,
    kind: input.kind,
    scope: input.scope,
    name: input.name,
    location: input.location,
    owner: input.owner,
    ownership: "project-exclusive",
    function: input.function,
    consumers: input.consumers,
    label: input.installationId,
    installationId: input.installationId,
    sizeBytes: isDirectory
      ? input.kind === "model-cache"
        ? treeSize(input.location)
        : null
      : isSocket
        ? 0
        : stat.size,
    checksum:
      isDirectory || isSocket || input.kind === "credential" || input.kind === "tls"
        ? null
        : sha256File(input.location),
    status: "active",
    state: input.state,
    verification: isSocket
      ? "socket ada"
      : isDirectory
        ? "direktori ada dan dapat dibaca"
        : "sha256 dicatat",
    cleanupAction: input.cleanupAction,
    createdAt: input.previous?.createdAt ?? input.now,
    updatedAt: input.now,
    lastUsedAt: input.previous?.lastUsedAt ?? null,
    lastVerifiedAt: input.now,
  };
}

function recordInstalledAssets(input: {
  layout: HostLayout;
  inventory: InstallationInventory;
  releaseDir: string;
  version: string;
  now: Date;
}): void {
  const nowText = input.now.toISOString();
  const owner =
    process.env["USER"] ??
    process.env["USERNAME"] ??
    `uid-${String(input.layout.uid ?? process.getuid?.() ?? 0)}`;
  const existingByLocation = new Map(
    input.inventory.assets.map((asset) => [asset.location, asset]),
  );
  const managed: InstallationAsset[] = [];
  const add = (
    kind: string,
    name: string,
    location: string,
    functionText: string,
    consumers: "nightly" | "preview" | "both" | "none",
    state: string,
    cleanupAction: string,
  ): void => {
    if (!existsSync(location)) return;
    managed.push(
      assetForPath({
        installationId: input.inventory.installationId,
        kind,
        scope: "server",
        name,
        location,
        owner,
        function: functionText,
        consumers,
        now: nowText,
        state,
        cleanupAction,
        previous: existingByLocation.get(location),
      }),
    );
  };
  const managedDirectories: ReadonlyArray<{
    kind: string;
    name: string;
    location: string;
    functionText: string;
    cleanupAction: string;
  }> = [
    {
      kind: "install-root",
      name: "Instalasi Gemastik",
      location: input.layout.installRoot,
      functionText: "Akar instalasi milik pengguna",
      cleanupAction: "hapus isi terkelola lalu direktori instalasi saat decommission",
    },
    {
      kind: "directory",
      name: "bin",
      location: input.layout.bin,
      functionText: "Perintah tetap instalasi",
      cleanupAction: "hapus perintah dan direktori bin saat decommission",
    },
    {
      kind: "directory",
      name: "releases",
      location: input.layout.releases,
      functionText: "Kumpulan rilis terverifikasi",
      cleanupAction: "hapus rilis dan direktori releases saat decommission",
    },
    {
      kind: "directory",
      name: "config",
      location: input.layout.config,
      functionText: "Konfigurasi instalasi",
      cleanupAction: "hapus konfigurasi dan direktori config saat decommission",
    },
    {
      kind: "directory",
      name: "secrets",
      location: input.layout.secrets.root,
      functionText: "Direktori kunci privat milik user",
      cleanupAction: "hapus kunci dan direktori secrets saat decommission",
    },
    {
      kind: "directory",
      name: "secrets-nightly",
      location: input.layout.secrets.nightly,
      functionText: "Kredensial App verifier nightly",
      cleanupAction: "hapus kredensial nightly saat decommission",
    },
    {
      kind: "directory",
      name: "secrets-preview",
      location: input.layout.secrets.preview,
      functionText: "Kredensial App preview",
      cleanupAction: "hapus kredensial preview saat decommission",
    },
    {
      kind: "directory",
      name: "secrets-tls",
      location: input.layout.secrets.tls,
      functionText: "Sertifikat dan kunci TLS preview",
      cleanupAction: "hapus TLS server saat decommission",
    },
    {
      kind: "directory",
      name: "state",
      location: input.layout.state,
      functionText: "State supervisor, antrean, lock, dan inventaris",
      cleanupAction: "hapus state dan database antrean saat decommission",
    },
    {
      kind: "directory",
      name: "queue",
      location: input.layout.queueDir,
      functionText: "Direktori antrean preview",
      cleanupAction: "hapus antrean SQLite beserta WAL saat decommission",
    },
    {
      kind: "directory",
      name: "runs",
      location: input.layout.runs,
      functionText: "Ruang run sementara",
      cleanupAction: "hapus run yang tersisa lalu direktori runs saat decommission",
    },
    {
      kind: "directory",
      name: "runs-previews",
      location: path.join(input.layout.runs, "previews"),
      functionText: "Ruang runtime preview per sesi",
      cleanupAction: "hapus runtime preview saat decommission",
    },
    {
      kind: "directory",
      name: "runs-nightly",
      location: path.join(input.layout.runs, "nightly"),
      functionText: "Ruang runtime nightly per run",
      cleanupAction: "hapus runtime nightly saat decommission",
    },
    {
      kind: "directory",
      name: "images",
      location: input.layout.images,
      functionText: "Image guest dan overlay sementara",
      cleanupAction: "hapus image milik instalasi saat decommission",
    },
    {
      kind: "directory",
      name: "cache",
      location: input.layout.cache,
      functionText: "Cache tervalidasi milik pengguna",
      cleanupAction: "hapus cache milik instalasi saat decommission",
    },
    {
      kind: "directory",
      name: "logs",
      location: input.layout.logs,
      functionText: "Log operasi instalasi",
      cleanupAction: "hapus log instalasi saat decommission",
    },
    {
      kind: "directory",
      name: "backups",
      location: input.layout.backups,
      functionText: "Cadangan rilis dan antrean",
      cleanupAction: "hapus cadangan instalasi saat decommission",
    },
  ];
  for (const directory of managedDirectories) {
    add(
      directory.kind,
      directory.name,
      directory.location,
      directory.functionText,
      "both",
      "active",
      directory.cleanupAction,
    );
  }
  add(
    "release",
    `Rilis ${input.version}`,
    input.releaseDir,
    "Rilis terverifikasi supervisor, broker, proxy, dan dispatcher",
    "both",
    "installed",
    "hapus rilis saat decommission",
  );
  add(
    "symlink",
    "current",
    input.layout.current,
    "Tautan aktif ke rilis terverifikasi",
    "both",
    "active",
    "lepas tautan tanpa mengikuti target",
  );
  for (const [name, relative] of Object.entries(FIXED_COMMANDS)) {
    add(
      "command",
      name,
      path.join(input.layout.bin, name),
      `Perintah tetap ${name} (${relative})`,
      "both",
      "installed",
      "hapus perintah tetap saat decommission",
    );
  }
  for (const name of [
    "preview-contract.json",
    "preview-launcher.json",
    "preview-supervisor.json",
    "preview-release.json",
    "receiver-launcher.json",
    "broker.json",
    "preview-egress-allowlist.json",
    "receiver-egress-allowlist.json",
    "preview-proxy.env",
    "preview-supervisor.env",
    "broker.env",
    "ai-plane-host.env",
  ]) {
    add(
      "config",
      name,
      path.join(input.layout.config, name),
      "Konfigurasi instalasi milik user",
      "both",
      "installed",
      "hapus konfigurasi saat decommission",
    );
  }
  const managedUnits: ReadonlyArray<{
    name: string;
    functionText: string;
    consumers: "nightly" | "preview" | "both";
  }> = [
    {
      name: "gemastik-supervisor.service",
      functionText: "Unit systemd user untuk supervisor preview",
      consumers: "preview",
    },
    {
      name: "gemastik-preview-proxy.service",
      functionText: "Unit systemd user untuk proxy preview",
      consumers: "preview",
    },
    {
      name: "gemastik-result-relay.service",
      functionText: "Unit systemd user untuk relay hasil penerima JIT nightly",
      consumers: "nightly",
    },
    {
      name: "gemastik-ai-reranker.service",
      functionText: "Unit systemd user untuk layanan reranker host AI",
      consumers: "both",
    },
    {
      name: "gemastik-ai-mineru.service",
      functionText: "Unit systemd user untuk layanan MinerU host AI",
      consumers: "both",
    },
  ];
  for (const unit of managedUnits) {
    add(
      "unit",
      unit.name,
      path.join(input.layout.systemdUser, unit.name),
      unit.functionText,
      unit.consumers,
      "installed",
      "hentikan, nonaktifkan, dan hapus unit saat decommission",
    );
    add(
      "symlink",
      `enable:${unit.name}`,
      path.join(input.layout.systemdUser, "default.target.wants", unit.name),
      `Tautan enable untuk ${unit.name}`,
      unit.consumers,
      "enabled",
      "lepas tautan enable tanpa mengikuti target saat decommission",
    );
  }
  const credentialFiles: ReadonlyArray<{
    kind: string;
    name: string;
    location: string;
    functionText: string;
    consumers: "nightly" | "preview" | "both";
  }> = [
    {
      kind: "credential",
      name: "verifier-app.json",
      location: path.join(input.layout.secrets.nightly, "verifier-app.json"),
      functionText: "Metadata App verifier nightly (identitas tanpa nilai rahasia)",
      consumers: "nightly",
    },
    {
      kind: "credential",
      name: "verifier-app.pem",
      location: path.join(input.layout.secrets.nightly, "verifier-app.pem"),
      functionText: "Kunci privat App verifier nightly",
      consumers: "nightly",
    },
    {
      kind: "credential",
      name: "preview-app.json",
      location: path.join(input.layout.secrets.preview, "preview-app.json"),
      functionText: "Metadata App preview (identitas tanpa nilai rahasia)",
      consumers: "preview",
    },
    {
      kind: "credential",
      name: "preview-app.pem",
      location: path.join(input.layout.secrets.preview, "preview-app.pem"),
      functionText: "Kunci privat App preview",
      consumers: "preview",
    },
    {
      kind: "tls",
      name: "preview.crt",
      location: path.join(input.layout.secrets.tls, "preview.crt"),
      functionText: "Sertifikat TLS preview",
      consumers: "preview",
    },
    {
      kind: "tls",
      name: "preview.key",
      location: path.join(input.layout.secrets.tls, "preview.key"),
      functionText: "Kunci privat TLS preview",
      consumers: "preview",
    },
  ];
  for (const file of credentialFiles) {
    add(
      file.kind,
      file.name,
      file.location,
      file.functionText,
      file.consumers,
      "installed",
      "hapus berkas kredensial saat decommission",
    );
  }
  const modelCaches: ReadonlyArray<{
    name: string;
    location: string;
    functionText: string;
  }> = [
    {
      name: "mineru-pipeline",
      location: path.join(input.layout.cache, "models", "mineru-pipeline"),
      functionText:
        "Cache model MinerU tervalidasi revisi 27bffb795f8e3f15c320c6fc6e52f3f48f91a526 (12 berkas lock)",
    },
    {
      name: "bge-reranker-v2-m3",
      location: path.join(input.layout.cache, "models", "bge-reranker-v2-m3"),
      functionText:
        "Cache model reranker BAAI/bge-reranker-v2-m3 revisi 953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e",
    },
  ];
  for (const cache of modelCaches) {
    if (!existsSync(cache.location)) continue;
    const asset = assetForPath({
      installationId: input.inventory.installationId,
      kind: "model-cache",
      scope: "server",
      name: cache.name,
      location: cache.location,
      owner,
      function: cache.functionText,
      consumers: "both",
      now: nowText,
      state: "retained",
      cleanupAction: "hapus cache model saat decommission proyek",
      previous: existingByLocation.get(cache.location),
    });
    managed.push({ ...asset, status: "retained" });
  }
  add(
    "socket",
    "web.sock",
    input.layout.runtimeSocket,
    "Socket TLS proxy preview di direktori runtime",
    "preview",
    "active",
    "hentikan proxy lalu hapus socket saat decommission",
  );
  add(
    "directory",
    "preview-channels",
    path.join(input.layout.runtimeRoot, "preview-channels"),
    "Direktori socket kanal privat VM preview",
    "preview",
    "active",
    "hapus setelah VM preview berhenti saat decommission",
  );
  add(
    "image",
    "preview-guest.qcow2",
    path.join(input.layout.images, "preview-guest.qcow2"),
    "Image guest preview terverifikasi",
    "preview",
    "installed",
    "hapus image guest preview saat decommission",
  );
  add(
    "image-manifest",
    "preview-manifest.json",
    path.join(input.layout.images, "preview-manifest.json"),
    "Manifest digest image guest preview",
    "preview",
    "installed",
    "hapus manifest image preview saat decommission",
  );
  add(
    "image",
    "receiver.qcow2",
    path.join(input.layout.images, "receiver.qcow2"),
    "Image guest penerima JIT nightly terverifikasi",
    "nightly",
    "installed",
    "hapus image guest penerima nightly saat decommission",
  );
  add(
    "image-manifest",
    "manifest.json",
    path.join(input.layout.images, "manifest.json"),
    "Manifest digest image guest penerima JIT nightly",
    "nightly",
    "installed",
    "hapus manifest image penerima nightly saat decommission",
  );
  const managedLocations = new Set(managed.map((asset) => asset.location));
  const retained = input.inventory.assets
    .filter((asset) => !managedLocations.has(asset.location))
    .map((asset): InstallationAsset => {
      if (asset.kind !== "release" || asset.status !== "active") return asset;
      return {
        ...asset,
        status: "retained",
        state: "retained-rollback",
        function:
          "Rilis sebelumnya untuk rollback; tinjau ulang paling lambat 7 hari setelah penggantian",
        cleanupAction: "hapus rilis rollback setelah masa retensi berakhir",
        updatedAt: nowText,
        lastVerifiedAt: nowText,
      };
    });
  const updated: InstallationInventory = {
    ...input.inventory,
    updatedAt: nowText,
    releaseSha: input.version,
    assets: [...retained, ...managed],
  };
  saveServerInventory(input.layout, updated);
}

function validateVersion(version: string): string {
  if (!VERSION_PATTERN.test(version)) throw new Error("Versi rilis tidak valid");
  return version;
}

function shouldSkip(name: string): boolean {
  return (
    SKIPPED_NAMES.has(name) ||
    name.endsWith(".test.ts") ||
    name === "preview-test-support.ts" ||
    name.endsWith(".pyc") ||
    name.startsWith(".preview-run")
  );
}

function copyReleaseTree(sourceRoot: string, destination: string): void {
  const entries = readdirSync(sourceRoot).sort();
  for (const entry of entries) {
    if (shouldSkip(entry)) continue;
    const source = path.join(sourceRoot, entry);
    const target = path.join(destination, entry);
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) throw new Error(`Symlink tidak boleh ada di source rilis: ${entry}`);
    if (stat.isDirectory()) {
      cpSync(source, target, {
        recursive: true,
        dereference: false,
        filter: (candidate) => !shouldSkip(path.basename(candidate)),
      });
    } else if (stat.isFile()) {
      copyFileSync(source, target);
    }
  }
}

function defaultNpmRunner(input: { libDir: string; nodeBinary: string }): void {
  const nodeDir = path.dirname(input.nodeBinary);
  const npm = path.join(nodeDir, process.platform === "win32" ? "npm.cmd" : "npm");
  if (!existsSync(npm)) {
    throw new Error("npm produksi tidak tersedia di samping biner Node");
  }
  try {
    execFileSync(npm, ["ci", "--no-audit", "--no-fund", "--include=dev"], {
      cwd: input.libDir,
      env: {
        ...process.env,
        PATH: `${nodeDir}${path.delimiter}${process.env["PATH"] ?? ""}`,
        CI: "true",
        NPM_CONFIG_UPDATE_NOTIFIER: "false",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    let detail = "";
    if (typeof error === "object" && error !== null && "stderr" in error) {
      const stderr = error.stderr;
      if (typeof stderr === "string") detail = stderr;
      else if (Buffer.isBuffer(stderr)) detail = stderr.toString("utf8");
    }
    detail = detail.trim().slice(-2000);
    if (!detail) detail = error instanceof Error ? error.message : String(error);
    throw new Error(`npm ci gagal: ${detail}`);
  }
}

function assertNoSymlinkPath(root: string, relativePath: string): void {
  let current = root;
  for (const segment of relativePath.split("/")) {
    if (!segment) continue;
    current = path.join(current, segment);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error(`Path rilis tidak boleh melewati symlink: ${relativePath}`);
    }
  }
}

function validateRuntimeDependencies(libDir: string): void {
  const packageFile = path.join(libDir, "package.json");
  const rootPackage = readJsonFile(packageFile);
  if (!isRecord(rootPackage)) throw new Error("package.json rilis tidak valid");
  const sections = [rootPackage["dependencies"], rootPackage["devDependencies"]];
  for (const [name, directoryName] of Object.entries(RUNTIME_DEPENDENCIES)) {
    const spec = sections
      .filter(isRecord)
      .map((section) => section[name])
      .find((value): value is string => typeof value === "string");
    if (spec === undefined)
      throw new Error(`Dependensi runtime ${name} tidak dipatok di package.json`);
    const manifestFile = path.join(libDir, "node_modules", directoryName, "package.json");
    if (!existsSync(manifestFile)) {
      throw new Error(`Dependensi runtime ${name} tidak terpasang di node_modules`);
    }
    const dependencyPackage = readJsonFile(manifestFile);
    if (!isRecord(dependencyPackage) || typeof dependencyPackage["version"] !== "string") {
      throw new Error(`Manifest dependensi runtime ${name} tidak valid`);
    }
    const installedVersion = dependencyPackage["version"];
    if (/^[0-9]+\.[0-9]+\.[0-9]+$/.test(spec) && installedVersion !== spec) {
      throw new Error(
        `Versi dependensi runtime ${name} tidak cocok: ${installedVersion} != ${spec}`,
      );
    }
  }
  validateTrustedControllerLayout(libDir);
  const suiteRelative = "infra/ephemeral-staging/scripts/staging-suite.ts";
  assertNoSymlinkPath(libDir, suiteRelative);
  const suiteStat = lstatSync(path.join(libDir, suiteRelative));
  if (!suiteStat.isFile()) throw new Error("Skrip suite pengendali bukan berkas reguler");
  validateTrustedMirrorDependencies(libDir);
}

function installRuntimeDependencies(
  sourceRoot: string,
  libDir: string,
  nodeBinary: string,
  npmRunner: (input: { libDir: string; nodeBinary: string }) => void,
): void {
  for (const name of ["package.json", "package-lock.json"]) {
    if (!existsSync(path.join(sourceRoot, name))) {
      throw new Error(`${name} sumber tidak ditemukan`);
    }
  }
  const rootPackage = readJsonFile(path.join(sourceRoot, "package.json"));
  if (!isRecord(rootPackage)) throw new Error("package.json sumber tidak valid");
  try {
    npmRunner({ libDir, nodeBinary });
  } catch (error) {
    throw new Error(
      `Instalasi dependensi rilis gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  validateRuntimeDependencies(libDir);
  verifyPlaywrightTestPatch({ root: libDir });
}

function listFiles(root: string, prefix = ""): InstalledReleaseFile[] {
  const result: InstalledReleaseFile[] = [];
  const rootResolved = path.resolve(root);
  for (const entry of readdirSync(path.join(root, prefix)).sort()) {
    const relative = prefix === "" ? entry : `${prefix}/${entry}`;
    const absolute = path.join(root, relative);
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      const target = realpathSync(absolute);
      const relativeTarget = path.relative(rootResolved, target);
      if (
        relativeTarget === "" ||
        relativeTarget.startsWith("..") ||
        path.isAbsolute(relativeTarget)
      ) {
        throw new Error(`Link internal rilis keluar dari root: ${relative}`);
      }
      continue;
    }
    if (stat.isDirectory()) result.push(...listFiles(root, relative));
    else if (stat.isFile()) result.push({ path: relative, sha256: sha256File(absolute) });
  }
  return result;
}

function replaceStringDeep(value: unknown, replacements: ReadonlyArray<[string, string]>): unknown {
  if (typeof value === "string") {
    let result = value;
    for (const [from, to] of replacements) result = result.split(from).join(to);
    return result;
  }
  if (isUnknownArray(value)) return value.map((entry) => replaceStringDeep(entry, replacements));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, replaceStringDeep(entry, replacements)]),
    );
  }
  return value;
}

function receiverManifestDigests(layout: HostLayout): {
  guestImageSha256: string;
  qemuSystemSha256: string;
  qemuImgSha256: string;
} {
  const zero = "0".repeat(64);
  const file = path.join(layout.images, "manifest.json");
  if (!existsSync(file))
    return { guestImageSha256: zero, qemuSystemSha256: zero, qemuImgSha256: zero };
  try {
    const raw = readJsonFile(file);
    if (!isRecord(raw))
      return { guestImageSha256: zero, qemuSystemSha256: zero, qemuImgSha256: zero };
    const guest = isRecord(raw["guestImage"]) ? raw["guestImage"] : null;
    const qemu = isRecord(raw["qemu"]) ? raw["qemu"] : null;
    const digest = (value: unknown): string =>
      typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : zero;
    return {
      guestImageSha256: digest(guest?.["sha256"]),
      qemuSystemSha256: digest(qemu?.["systemSha256"]),
      qemuImgSha256: digest(qemu?.["imgSha256"]),
    };
  } catch {
    return { guestImageSha256: zero, qemuSystemSha256: zero, qemuImgSha256: zero };
  }
}

export function previewConfigTemplates(
  layout: HostLayout,
  nodeBinary: string,
): Record<string, unknown> {
  const receiverDigests = receiverManifestDigests(layout);
  const uid = layout.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
  const replacements: ReadonlyArray<[string, string]> = [
    ["/home/faishal", layout.home],
    ["/run/user/1004/gemastik/web.sock", layout.runtimeSocket],
    ["/run/user/1004/gemastik", layout.runtimeRoot],
  ];
  const templates: Record<string, unknown> = {
    "preview-contract.json": replaceStringDeep(
      {
        schemaVersion: 2,
        repository: "gemastik2026/gemastik",
        repositoryId: 1279226035,
        allowedRepositories: [
          "gemastik2026/gemastik",
          "gemastik2026/gemastik-ci-acceptance-public",
        ],
        targetBranch: "staging",
        label: "preview",
        command: "/preview",
        requiredChecks: [
          {
            kind: "workflow_run",
            name: "pr-validation",
            runTitlePrefix: "Validasi PR",
            workflowPath: ".github/workflows/pr.yml",
            event: "pull_request",
            publisherId: 15368,
            publisherLogin: "github-actions[bot]",
          },
        ],
        permissions: { manage: ["write", "maintain", "admin"], maintain: ["maintain", "admin"] },
        sessionTtlMs: 7200000,
        extendTtlMs: 3600000,
        maxSessionTtlMs: 21600000,
        idleTimeoutMs: 1800000,
        buildTimeoutMs: 2700000,
        startupTimeoutMs: 900000,
        cleanupTimeoutMs: 1200000,
        previewDomain: "preview.localhost",
        platformHostnameTemplate: "pr-{pr}.{domain}",
        ppidHostnameTemplate: "ppid-pr-{pr}.{domain}",
        environmentTemplate: "preview-pr-{pr}",
        proxy: {
          socketPath: layout.runtimeSocket,
          tlsCertFile: path.join(layout.secrets.tls, "preview.crt"),
          tlsKeyFile: path.join(layout.secrets.tls, "preview.key"),
          inactiveStatus: 404,
          revokedStatus: 410,
          allowedServices: ["platform", "ppid-gateway"],
          upstreamTimeoutMs: 30000,
          revocationSweepMs: 250,
        },
        vmProfile: {
          cpus: 4,
          memoryMiB: 8192,
          diskGiB: 60,
          egress: "restricted",
          isolatedModules: ["qemu", "preview-http-channel", "preview-ai-channel"],
          allowHostDockerSocket: false,
          allowWritableSharedCache: false,
          allowProductionCredentials: false,
          aiGateway: "host-ai-gateway",
        },
        isolatedRequirements: {
          realAiPlane: true,
          officialMigrations: true,
          uniqueCredentialsPerRun: true,
          uniqueDatabasePerRun: true,
          uniqueBucketPerRun: true,
          uniqueVolumePerRun: true,
          blockExternalSending: true,
          blockProductionMutation: true,
          disableFixturesMocksTestRunners: true,
        },
        ownerActorIds: [141229114],
        githubPollIntervalMs: 60000,
        previewPort: 13443,
      },
      replacements,
    ),
    "preview-launcher.json": {
      schemaVersion: 1,
      stateRoot: layout.state,
      workRoot: path.join(layout.runs, "previews"),
      qemuBinary: "/usr/bin/qemu-system-x86_64",
      qemuBinarySha256: "0000000000000000000000000000000000000000000000000000000000000000",
      guestImage: path.join(layout.images, "preview-guest.qcow2"),
      guestImageSha256: "0000000000000000000000000000000000000000000000000000000000000000",
      qemuImgBinary: "/usr/bin/qemu-img",
      privateChannelSocketDir: path.join(layout.runtimeRoot, "preview-channels"),
      platformChannelName: "preview-platform-http",
      ppidChannelName: "preview-ppid-http",
      platformTarget: "http://127.0.0.1:19190",
      ppidTarget: "http://127.0.0.1:19191",
      platformHealthUrl: "http://127.0.0.1:19190/api/health",
      ppidHealthUrl: "http://127.0.0.1:19191/api/health",
      readinessTimeoutMs: 2700000,
      probeIntervalMs: 5000,
      processStopGraceMs: 30000,
      aiChannelName: "preview-ai-http",
      aiOllamaBaseUrl: "http://127.0.0.1:11434",
      aiRerankBaseUrl: "http://127.0.0.1:8001",
      aiMineruBaseUrl: "http://127.0.0.1:8000",
      aiAllowedModels: ["gemma4:26b", "bge-m3", "bge-m3:latest", "BAAI/bge-reranker-v2-m3"],
      aiRequestTimeoutMs: 1800000,
    },
    "preview-supervisor.json": {
      schemaVersion: 1,
      stateRoot: layout.state,
      contractFile: path.join(layout.config, "preview-contract.json"),
      adapterModule: path.join(
        layout.current,
        "lib",
        "scripts",
        "ephemeral-staging",
        "preview-host-adapter.ts",
      ),
      intervalMs: 10000,
    },
    "preview-release.json": {
      schemaVersion: 1,
      stateRoot: layout.state,
      workRoot: path.join(layout.runs, "previews"),
      backupRoot: path.join(layout.backups, "preview-release"),
      releaseStateFile: path.join(layout.state, "release-state.json"),
      allowedTargetRoots: [layout.releases, layout.config, layout.bin, layout.systemdUser],
      services: {
        supervisor: "gemastik-supervisor.service",
        edge: ["gemastik-preview-proxy.service"],
        ingress: [],
      },
      cleanupCommand: [
        nodeBinary,
        "--preserve-symlinks-main",
        path.join(
          layout.current,
          "lib",
          "scripts",
          "ephemeral-staging",
          "preview-release-cleanup.ts",
        ),
      ],
      schedulerProcessPattern: "preview-supervisor.ts",
    },
    "receiver-launcher.json": {
      schemaVersion: 1,
      workRoot: path.join(layout.runs, "receiver"),
      guestImagePath: path.join(layout.images, "receiver.qcow2"),
      guestImageSha256: receiverDigests.guestImageSha256,
      qemuSystemPath: "/usr/bin/qemu-system-x86_64",
      qemuSystemSha256: receiverDigests.qemuSystemSha256,
      qemuImgPath: "/usr/bin/qemu-img",
      qemuImgSha256: receiverDigests.qemuImgSha256,
      kvmDevicePath: "/dev/kvm",
      egressAllowlistPath: path.join(layout.config, "receiver-egress-allowlist.json"),
      egressMetaCachePath: path.join(layout.cache, "receiver-github-meta.json"),
      resultRelaySocket: path.join(layout.state, "receiver", "result.sock"),
      jitSocketRoot: path.join(layout.runtimeRoot, "jit"),
      cgroupRoot: `/sys/fs/cgroup/user.slice/user-${String(uid)}.slice/user@${String(uid)}.service/app.slice`,
      memoryMaxBytes: 4294967296,
      pidsMax: 512,
      cpuQuotaMicros: 200000,
      cpuPeriodMicros: 100000,
      memoryMiB: 2048,
      smp: 2,
      jitDeliveryTimeoutMs: 60000,
      terminateTimeoutMs: 10000,
    },
    "broker.json": {
      schemaVersion: 1,
      target: { repository: "gemastik2026/gemastik", repositoryId: 1279226035 },
      stateRoot: layout.state,
      workRoot: path.join(layout.runs, "nightly"),
      controllerRoot: path.join(layout.current, "lib"),
      cacheRoot: layout.cache,
      modelStorageRoot: "/mnt/model-storage",
      adapterModule: path.join(
        layout.current,
        "lib",
        "scripts",
        "ephemeral-staging",
        "host-adapter.ts",
      ),
      workflowPath: ".github/workflows/nightly.yml",
      stagingJobName: "staging",
      gpuDevices: ["1"],
      signingKeyEnv: "GEMASTIK_BROKER_SIGNING_KEY",
      assignmentTimeoutMs: 300000,
      leaseTtlMs: 21600000,
      hostLockTtlMs: 21600000,
      maxRequestBytes: 2097152,
      protectedPaths: ["/mnt/model-storage"],
      previewQueueRoot: layout.state,
    },
  };
  return templates;
}

function ensurePrivateDirectories(layout: HostLayout): void {
  const directories: Array<[string, number]> = [
    [layout.installRoot, 0o700],
    [layout.bin, 0o700],
    [layout.releases, 0o700],
    [layout.config, 0o700],
    [layout.secrets.root, 0o700],
    [layout.secrets.nightly, 0o700],
    [layout.secrets.preview, 0o700],
    [layout.secrets.tls, 0o700],
    [layout.state, 0o700],
    [layout.runs, 0o700],
    [layout.images, 0o700],
    [layout.cache, 0o700],
    [layout.logs, 0o700],
    [layout.backups, 0o700],
    [layout.systemdUser, 0o755],
  ];
  for (const [directory, mode] of directories) {
    mkdirSync(directory, { recursive: true, mode });
    chmodSync(directory, mode);
  }
  for (const directory of [
    layout.queueDir,
    path.join(layout.runs, "previews"),
    path.join(layout.runs, "nightly"),
    path.join(layout.runs, "receiver"),
    path.join(layout.state, "receiver"),
    path.join(layout.state, "results"),
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }
}

function isLegacyTrustedQualityCheck(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    value["kind"] === "commit_status" &&
    value["name"] === "trusted-quality-policy" &&
    value["context"] === "trusted-quality-policy" &&
    value["creatorId"] === 41898282 &&
    value["creatorLogin"] === "github-actions[bot]" &&
    value["workflowPath"] === ".github/workflows/trusted-quality.yml" &&
    value["targetRunPathPattern"] === "/actions/runs/"
  );
}

interface PreparedPreviewContractUpdate {
  file: string;
  original: string;
  next: unknown;
}

function contractError(error: unknown): string {
  return error instanceof Error ? error.message : "kesalahan tidak diketahui";
}

function previewContractForValidation(layout: HostLayout, contract: unknown): unknown {
  if (!isRecord(contract)) return contract;
  const proxy = contract["proxy"];
  if (!isRecord(proxy)) return contract;
  const normalizedProxy: Record<string, unknown> = { ...proxy };
  if (normalizedProxy["socketPath"] === layout.runtimeSocket) {
    normalizedProxy["socketPath"] = "/run/user/1004/gemastik/web.sock";
  }
  if (normalizedProxy["tlsCertFile"] === path.join(layout.secrets.tls, "preview.crt")) {
    normalizedProxy["tlsCertFile"] = "/home/gemastik/.gemastik/secrets/tls/preview.crt";
  }
  if (normalizedProxy["tlsKeyFile"] === path.join(layout.secrets.tls, "preview.key")) {
    normalizedProxy["tlsKeyFile"] = "/home/gemastik/.gemastik/secrets/tls/preview.key";
  }
  return { ...contract, proxy: normalizedProxy };
}

function prepareInstalledPreviewContractUpdate(
  layout: HostLayout,
): PreparedPreviewContractUpdate | null {
  const file = path.join(layout.config, "preview-contract.json");
  if (!existsSync(file)) return null;
  let original: string;
  try {
    original = readFileSync(file, "utf8");
  } catch {
    throw new Error("Kontrak preview terpasang tidak dapat dibaca");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(original.replace(/^\uFEFF/, "")) as unknown;
  } catch {
    throw new Error("Kontrak preview terpasang bukan JSON valid");
  }
  if (!isRecord(parsed)) {
    throw new Error("Kontrak preview terpasang wajib berupa objek");
  }
  const requiredChecks = parsed["requiredChecks"];
  if (!isUnknownArray(requiredChecks)) {
    throw new Error("Kontrak preview terpasang requiredChecks wajib berupa larik");
  }
  const remaining = requiredChecks.filter((entry) => !isLegacyTrustedQualityCheck(entry));
  if (remaining.length === requiredChecks.length) {
    try {
      validatePreviewContract(previewContractForValidation(layout, parsed));
    } catch (error) {
      throw new Error(`Kontrak preview terpasang tidak valid: ${contractError(error)}`);
    }
    return null;
  }
  const next = { ...parsed, requiredChecks: remaining };
  try {
    validatePreviewContract(previewContractForValidation(layout, next));
  } catch (error) {
    throw new Error(
      `Kontrak preview terpasang tidak valid setelah pembersihan legacy: ${contractError(error)}`,
    );
  }
  return { file, original, next };
}

function writePreparedPreviewContract(update: PreparedPreviewContractUpdate): void {
  atomicWriteJson(update.file, update.next, 0o600);
  chmodSync(update.file, 0o600);
}

function restorePreparedPreviewContract(update: PreparedPreviewContractUpdate): void {
  atomicWriteFile(update.file, update.original, { mode: 0o600 });
  chmodSync(update.file, 0o600);
}

function writeConfigsIfMissing(
  layout: HostLayout,
  nodeBinary: string,
  version: string,
  installationId: string,
  sourceRoot: string,
): void {
  for (const [name, label] of [
    ["preview-egress-allowlist.json", "preview"],
    ["receiver-egress-allowlist.json", "penerima"],
  ] as const) {
    const target = path.join(layout.config, name);
    const receiver = name === "receiver-egress-allowlist.json";
    if (existsSync(target) && !receiver) continue;
    const bundled = path.join(sourceRoot, "infra", "ephemeral-staging", "config", name);
    if (!existsSync(bundled)) {
      throw new Error(`Allowlist egress ${label} bawaan tidak ditemukan`);
    }
    atomicWriteJson(
      target,
      loadPreviewEgressAllowlist(bundled, receiver ? { allowActionsWildcard: true } : {}),
      0o600,
    );
  }
  for (const [name, value] of Object.entries(previewConfigTemplates(layout, nodeBinary))) {
    const file = path.join(layout.config, name);
    if (!existsSync(file) || name === "receiver-launcher.json") {
      atomicWriteJson(file, value, 0o600);
    }
  }
  const envFiles: Array<[string, string]> = [
    [
      "ai-plane-host.env",
      `GEMASTIK_AI_IMAGE=gemastik/mineru:${version}\nGEMASTIK_INSTALLATION_ID=${installationId}\n`,
    ],
    [
      "preview-proxy.env",
      [
        `GEMASTIK_PREVIEW_STATE_ROOT=${layout.state}`,
        `GEMASTIK_PREVIEW_CONTRACT=${path.join(layout.config, "preview-contract.json")}`,
        "",
      ].join("\n"),
    ],
    [
      "preview-supervisor.env",
      [
        `GEMASTIK_PREVIEW_STATE_ROOT=${layout.state}`,
        `GEMASTIK_PREVIEW_CONTRACT=${path.join(layout.config, "preview-contract.json")}`,
        "# GEMASTIK_PREVIEW_APP_ID=",
        "# GEMASTIK_PREVIEW_INSTALLATION_ID=",
        "# GEMASTIK_PREVIEW_APP_PRIVATE_KEY=",
        "",
      ].join("\n"),
    ],
    [
      "broker.env",
      [
        "# GEMASTIK_BROKER_SIGNING_KEY=",
        "# GEMASTIK_VERIFIER_APP_FILE=",
        `DOCKER_HOST=unix:///run/user/${String(layout.uid ?? process.getuid?.() ?? 0)}/docker.sock`,
        `GEMASTIK_RUNTIME_GID=${String(layout.uid ?? process.getuid?.() ?? 0)}`,
        `GEMASTIK_RUNTIME_UID=${String(layout.uid ?? process.getuid?.() ?? 0)}`,
        "",
      ].join("\n"),
    ],
  ];
  for (const [name, content] of envFiles) {
    const file = path.join(layout.config, name);
    if (!existsSync(file)) atomicWriteFile(file, content, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function writeFixedCommands(layout: HostLayout, nodeBinary: string): void {
  for (const [name, relative] of Object.entries(FIXED_COMMANDS)) {
    const scriptPath = path.join("$HOME", ".gemastik", "current", "lib", ...relative.split("/"));
    const lines = ["#!/bin/sh", "set -eu"];
    if (DISPATCHER_ALIAS_COMMANDS.has(name)) {
      lines.push(`export SSH_ORIGINAL_COMMAND='~/.gemastik/bin/${name}'`);
    }
    lines.push(`exec ${shellQuote(nodeBinary)} --preserve-symlinks-main "${scriptPath}" "$@"`);
    const file = path.join(layout.bin, name);
    atomicWriteFile(file, `${lines.join("\n")}\n`, { mode: 0o700 });
    chmodSync(file, 0o700);
  }
}

const WORKFLOW_KEY_PATTERN =
  /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{20,}(?: [^\r\n]{0,200})?$/;
const AUTHORIZED_KEY_BEGIN = "# gemastik-workflow-dispatcher BEGIN";
const AUTHORIZED_KEY_END = "# gemastik-workflow-dispatcher END";

export function installWorkflowAuthorizedKey(layout: HostLayout, publicKeyInput: string): void {
  const normalized = publicKeyInput.trim();
  if (!WORKFLOW_KEY_PATTERN.test(normalized) || /["\\]/.test(normalized)) {
    throw new Error("Kunci publik workflow tidak valid");
  }
  if (layout.bin.includes('"') || /[\r\n\0]/.test(layout.bin)) {
    throw new Error("Path dispatcher tidak aman untuk authorized_keys");
  }
  const sshDir = path.join(layout.home, ".ssh");
  const authorizedKeys = path.join(sshDir, "authorized_keys");
  mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  chmodSync(sshDir, 0o700);
  let existing = "";
  if (existsSync(authorizedKeys)) {
    existing = readFileSync(authorizedKeys, "utf8");
  }
  const managedLine = `command="${path.join(layout.bin, "ssh-dispatcher")}",restrict ${normalized}`;
  const block = `${AUTHORIZED_KEY_BEGIN}\n${managedLine}\n${AUTHORIZED_KEY_END}`;
  const pattern = new RegExp(
    `${AUTHORIZED_KEY_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${AUTHORIZED_KEY_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  );
  const next = pattern.test(existing)
    ? existing.replace(pattern, block)
    : `${existing}${existing.length > 0 && !existing.endsWith("\n") ? "\n" : ""}${block}\n`;
  atomicWriteFile(authorizedKeys, next, { mode: 0o600 });
  chmodSync(authorizedKeys, 0o600);
}

function installSystemdUnits(sourceRoot: string, layout: HostLayout): void {
  for (const unit of [
    "gemastik-supervisor.service",
    "gemastik-preview-proxy.service",
    "gemastik-result-relay.service",
    "gemastik-ai-reranker.service",
    "gemastik-ai-mineru.service",
  ]) {
    const source = path.join(sourceRoot, "infra", "ephemeral-staging", "relays", unit);
    if (!existsSync(source)) throw new Error(`Unit systemd tidak ditemukan: ${unit}`);
    const target = path.join(layout.systemdUser, unit);
    atomicWriteFile(target, readFileSync(source, "utf8"), { mode: 0o644 });
  }
}

function activateCurrentLink(layout: HostLayout, releaseDir: string): void {
  const temporary = `${layout.current}.tmp-${String(process.pid)}-${String(Date.now())}`;
  rmSync(temporary, { recursive: true, force: true });
  if (process.platform === "win32") {
    symlinkSync(releaseDir, temporary, "junction");
  } else {
    symlinkSync(path.join("releases", path.basename(releaseDir)), temporary, "dir");
  }
  try {
    renameSync(temporary, layout.current);
  } catch {
    rmSync(layout.current, { recursive: true, force: true });
    renameSync(temporary, layout.current);
  }
}

export function installHostRelease(options: InstallHostOptions): InstallHostResult {
  const version = validateVersion(options.version);
  const sourceRoot = path.resolve(options.sourceRoot);
  if (!existsSync(path.join(sourceRoot, "scripts", "ephemeral-staging"))) {
    throw new Error("Source root tidak memuat scripts/ephemeral-staging");
  }
  const nodeBinary = options.nodeBinary ?? "/opt/node22.24.0/bin/node";
  if (!nodeBinary.startsWith("/") || /[\0\r\n]/.test(nodeBinary)) {
    throw new Error("Path biner Node tidak valid");
  }
  const layout = resolveHostLayout({
    home: options.home,
    xdgRuntimeDir: options.xdgRuntimeDir,
    xdgConfigHome: options.xdgConfigHome,
    uid: options.uid,
  });
  const now = options.now ?? (() => new Date());
  const currentTime = now();
  const existingInventory = loadServerInventory(layout);
  const { installationId, inventory } = resolveInstallationIdentity(
    layout,
    existingInventory,
    currentTime,
    version,
  );
  appendJournalEntry(layout, installationId, {
    schemaVersion: 1,
    installationId,
    kind: "install-release",
    target: layout.installRoot,
    phase: "intent",
    message: `memasang rilis ${version}`,
    at: currentTime.toISOString(),
  });
  ensurePrivateDirectories(layout);
  const releaseDir = path.join(layout.releases, version);
  if (existsSync(releaseDir)) throw new Error(`Rilis ${version} sudah terpasang`);
  const stagingDir = path.join(
    layout.releases,
    `.staging-${version}-${String(process.pid)}-${String(now().getTime())}`,
  );
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  let releaseInstalled = false;
  let contractUpdate: PreparedPreviewContractUpdate | null = null;
  let contractWritten: PreparedPreviewContractUpdate | null = null;
  try {
    const libDir = path.join(stagingDir, "lib");
    mkdirSync(libDir, { recursive: true, mode: 0o700 });
    copyReleaseTree(sourceRoot, libDir);
    installRuntimeDependencies(
      sourceRoot,
      libDir,
      nodeBinary,
      options.npmRunner ?? defaultNpmRunner,
    );
    atomicWriteFile(
      path.join(stagingDir, "package.json"),
      JSON.stringify(
        { name: "gemastik-host-release", private: true, type: "module", version },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    const files = listFiles(stagingDir);
    atomicWriteJson(
      path.join(stagingDir, "release-manifest.json"),
      {
        schemaVersion: 1,
        version,
        createdAt: now().toISOString(),
        sourceRoot: path.basename(sourceRoot),
        files,
      },
      0o600,
    );
    contractUpdate = prepareInstalledPreviewContractUpdate(layout);
    renameSync(stagingDir, releaseDir);
    releaseInstalled = true;
    if (contractUpdate !== null) {
      writePreparedPreviewContract(contractUpdate);
      contractWritten = contractUpdate;
    }
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    if (contractWritten !== null) {
      restorePreparedPreviewContract(contractWritten);
    }
    if (releaseInstalled) rmSync(releaseDir, { recursive: true, force: true });
    throw error;
  }
  try {
    activateCurrentLink(layout, releaseDir);
  } catch (error) {
    if (contractWritten !== null) {
      restorePreparedPreviewContract(contractWritten);
    }
    throw error;
  }
  writeConfigsIfMissing(layout, nodeBinary, version, installationId, sourceRoot);
  writeFixedCommands(layout, nodeBinary);
  installSystemdUnits(sourceRoot, layout);
  if (options.workflowPublicKey !== undefined) {
    installWorkflowAuthorizedKey(layout, options.workflowPublicKey);
  }
  const manifest = readJsonFile(path.join(releaseDir, "release-manifest.json"));
  if (!isRecord(manifest) || manifest["version"] !== version) {
    throw new Error("Manifest rilis tidak valid setelah pemasangan");
  }
  recordInstalledAssets({ layout, inventory, releaseDir, version, now: currentTime });
  appendJournalEntry(layout, installationId, {
    schemaVersion: 1,
    installationId,
    kind: "install-release",
    target: releaseDir,
    phase: "result",
    status: "ok",
    changed: true,
    message: `rilis ${version} terpasang nonaktif`,
    at: currentTime.toISOString(),
  });
  let activated = false;
  if (options.activate === true) {
    const runner =
      options.runner ??
      ((command: string, args: readonly string[]) => {
        execFileSync(command, [...args], { stdio: "inherit" });
      });
    runner("systemctl", ["--user", "daemon-reload"]);
    runner("systemctl", ["--user", "enable", "gemastik-supervisor.service"]);
    runner("systemctl", ["--user", "enable", "gemastik-preview-proxy.service"]);
    runner("systemctl", ["--user", "enable", "gemastik-result-relay.service"]);
    activated = true;
  }
  return {
    installationId,
    version,
    releaseDir,
    currentLink: layout.current,
    layout,
    files: listFiles(releaseDir),
    activated,
  };
}

function parseArgs(argv: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) throw new Error(`Argumen tidak dikenal: ${arg}`);
    const key = arg.slice(2);
    if (key === "activate") {
      result[key] = "true";
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Nilai --${key} wajib diisi`);
    result[key] = value;
    index += 1;
  }
  return result;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const home = args["home"] ?? process.env["HOME"] ?? process.env["USERPROFILE"];
  const source = args["source"] ?? process.cwd();
  const version = args["version"];
  if (!home) throw new Error("--home atau HOME wajib diisi");
  if (!version) throw new Error("--version wajib diisi");
  const result = installHostRelease({
    sourceRoot: source,
    version,
    home,
    xdgRuntimeDir: args["runtime-dir"] ?? process.env["XDG_RUNTIME_DIR"],
    xdgConfigHome: args["config-home"] ?? process.env["XDG_CONFIG_HOME"],
    nodeBinary: args["node"] ?? "/opt/node22.24.0/bin/node",
    activate: args["activate"] === "true",
    workflowPublicKey:
      args["workflow-public-key"] === undefined
        ? undefined
        : readFileSync(path.resolve(args["workflow-public-key"]), "utf8"),
  });
  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        installationId: result.installationId,
        version: result.version,
        releaseDir: result.releaseDir,
        currentLink: result.currentLink,
        activated: result.activated,
        fileCount: result.files.length,
      },
      null,
      2,
    ) + "\n",
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[install-host] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
