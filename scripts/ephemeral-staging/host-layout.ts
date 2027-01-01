import path from "node:path";
import process from "node:process";
import { pathInside, safeJoin, validateCacheRootPolicy } from "./util.ts";

export interface HostLayoutInput {
  home: string;
  xdgRuntimeDir?: string | undefined;
  xdgConfigHome?: string | undefined;
  uid?: number | undefined;
  cacheRoot?: string | undefined;
}

export interface HostLayout {
  home: string;
  uid: number | null;
  installRoot: string;
  bin: string;
  releases: string;
  current: string;
  config: string;
  secrets: {
    root: string;
    nightly: string;
    preview: string;
    tls: string;
  };
  state: string;
  runs: string;
  images: string;
  cache: string;
  logs: string;
  backups: string;
  systemdUser: string;
  runtimeRoot: string;
  runtimeSocket: string;
  laptopReportsRoot: string;
  laptopTls: string;
  installationFile: string;
  hostLockFile: string;
  queueDir: string;
  queueFile: string;
  installationReportDir(installationId: string): string;
  installationInventoryFile(installationId: string): string;
  journalFile(installationId: string): string;
}

const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function requireAbsolute(label: string, value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /[\0\r\n]/.test(value) ||
    !path.isAbsolute(value)
  ) {
    throw new Error(`${label} wajib path absolut`);
  }
  const segments = value.split(/[\\/]+/);
  if (segments.includes("..")) {
    throw new Error(`${label} tidak boleh mengandung segmen ..`);
  }
  return path.resolve(value);
}

function requireInside(label: string, root: string, candidate: string): string {
  if (!pathInside(root, candidate)) {
    throw new Error(`${label} keluar dari root yang diizinkan`);
  }
  return candidate;
}

function rootsOverlap(left: string, right: string): boolean {
  return pathInside(left, right) || pathInside(right, left);
}

export function validateInstallationId(installationId: string): string {
  if (!INSTALLATION_ID_PATTERN.test(installationId)) {
    throw new Error("ID instalasi tidak valid");
  }
  return installationId;
}

export function resolveHostLayout(input: HostLayoutInput): HostLayout {
  const home = requireAbsolute("home", input.home);
  const xdgConfigHome = requireAbsolute(
    "XDG_CONFIG_HOME",
    input.xdgConfigHome ?? path.join(home, ".config"),
  );
  const xdgRuntimeDir = requireAbsolute(
    "XDG_RUNTIME_DIR",
    input.xdgRuntimeDir ??
      path.join(
        "/run/user",
        String(input.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0)),
      ),
  );

  const installRoot = requireAbsolute("installRoot", path.join(home, ".gemastik"));
  const laptopReportsRoot = requireAbsolute(
    "laptopReportsRoot",
    path.join(home, ".gemastik-reports"),
  );
  const laptopTls = requireAbsolute("laptopTls", path.join(home, ".gemastik-preview", "tls"));
  const runtimeRoot = requireAbsolute("runtimeRoot", path.join(xdgRuntimeDir, "gemastik"));
  const systemdUser = requireAbsolute("systemdUser", path.join(xdgConfigHome, "systemd", "user"));

  if (installRoot === home || laptopReportsRoot === home || laptopTls === home) {
    throw new Error("Root instalasi tidak boleh sama dengan home");
  }
  if (rootsOverlap(installRoot, laptopReportsRoot)) {
    throw new Error("Root instalasi dan arsip laporan wajib terpisah");
  }
  if (rootsOverlap(installRoot, laptopTls)) {
    throw new Error("Root instalasi dan direktori TLS wajib terpisah");
  }
  if (rootsOverlap(installRoot, runtimeRoot)) {
    throw new Error("Root instalasi dan direktori runtime wajib terpisah");
  }
  if (rootsOverlap(laptopReportsRoot, laptopTls)) {
    throw new Error("Arsip laporan dan direktori TLS wajib terpisah");
  }
  if (pathInside(installRoot, systemdUser) || systemdUser === installRoot) {
    throw new Error("Direktori unit systemd tidak boleh berada di dalam root instalasi");
  }

  const underInstall = (label: string, ...parts: string[]): string =>
    requireInside(label, installRoot, path.join(installRoot, ...parts));

  const state = underInstall("state", "state");
  const secretsRoot = underInstall("secrets", "secrets");
  const defaultCache = underInstall("cache", "cache");
  const cache =
    input.cacheRoot === undefined
      ? defaultCache
      : (() => {
          const normalized = requireAbsolute("cacheRoot", input.cacheRoot);
          validateCacheRootPolicy(normalized, {
            home,
            installRoot,
            uid: input.uid,
            allowedDefaultRoot: defaultCache,
            forbiddenPaths: [
              "/mnt/model-storage/production",
              "/mnt/model-storage/research",
              "/mnt/model-storage/ci-cache",
              "/srv/production",
            ],
          });
          if (normalized !== defaultCache && pathInside(installRoot, normalized)) {
            throw new Error("cacheRoot kustom tidak boleh berada di dalam root instalasi");
          }
          return normalized;
        })();

  const layout: HostLayout = {
    home,
    uid: input.uid ?? null,
    installRoot,
    bin: underInstall("bin", "bin"),
    releases: underInstall("releases", "releases"),
    current: underInstall("current", "current"),
    config: underInstall("config", "config"),
    secrets: {
      root: secretsRoot,
      nightly: requireInside("secrets.nightly", secretsRoot, path.join(secretsRoot, "nightly")),
      preview: requireInside("secrets.preview", secretsRoot, path.join(secretsRoot, "preview")),
      tls: requireInside("secrets.tls", secretsRoot, path.join(secretsRoot, "tls")),
    },
    state,
    runs: underInstall("runs", "runs"),
    images: underInstall("images", "images"),
    cache,
    logs: underInstall("logs", "logs"),
    backups: underInstall("backups", "backups"),
    systemdUser,
    runtimeRoot,
    runtimeSocket: requireInside("runtimeSocket", runtimeRoot, path.join(runtimeRoot, "web.sock")),
    laptopReportsRoot,
    laptopTls,
    installationFile: requireInside(
      "installationFile",
      state,
      path.join(state, "installation.json"),
    ),
    hostLockFile: requireInside("hostLockFile", state, path.join(state, "host.lock")),
    queueDir: requireInside("queueDir", state, path.join(state, "preview")),
    queueFile: requireInside("queueFile", state, path.join(state, "preview", "queue.sqlite3")),
    installationReportDir(installationId: string): string {
      return safeJoin(laptopReportsRoot, validateInstallationId(installationId));
    },
    installationInventoryFile(installationId: string): string {
      return safeJoin(
        laptopReportsRoot,
        validateInstallationId(installationId),
        "installation-inventory.json",
      );
    },
    journalFile(installationId: string): string {
      return safeJoin(laptopReportsRoot, validateInstallationId(installationId), "journal.jsonl");
    },
  };
  return layout;
}

export function resolveLocalHostLayout(overrides: Partial<HostLayoutInput> = {}): HostLayout {
  return resolveHostLayout({
    home: overrides.home ?? process.env["HOME"] ?? process.env["USERPROFILE"] ?? "",
    xdgRuntimeDir: overrides.xdgRuntimeDir ?? process.env["XDG_RUNTIME_DIR"],
    xdgConfigHome: overrides.xdgConfigHome ?? process.env["XDG_CONFIG_HOME"],
    uid: overrides.uid,
    ...(overrides.cacheRoot !== undefined ? { cacheRoot: overrides.cacheRoot } : {}),
  });
}
