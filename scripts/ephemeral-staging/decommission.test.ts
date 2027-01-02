import assert from "node:assert/strict";
import {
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
  applyDecommission,
  buildDecommissionPlan,
  collectInventory,
  createRemoteHost,
  parseCliArgs,
  readPlanFile,
  runDecommissionCli,
  validateDecommissionPlan,
  verifyDecommission,
  type CommandRunner,
  type CommandResult,
  type DecommissionHost,
  type DecommissionPlan,
  type RemoteApplyRequest,
  type RemoteApplyResult,
  type RemoteObservation,
  type RemoteTransport,
} from "./decommission.ts";
import { resolveHostLayout, type HostLayout } from "./host-layout.ts";
import { isRecord, isUnknownArray } from "./util.ts";
import {
  ACCEPTANCE_REPOSITORY,
  REPOSITORY,
  REPOSITORY_ID,
  readJournal,
  saveLaptopInventoryCopy,
  type InstallationAsset,
  type InstallationInventory,
} from "./installation-inventory.ts";

const FIXED_NOW = new Date("2026-12-31T12:00:00.000Z");

interface SnapshotCliJson {
  installationId: string;
  archive: { directory: string; json: string; markdown: string };
  assets: Array<{ name: string; ownership: string; scope: string }>;
  scopes: Array<{ scope: string; status: string; reason: string | null }>;
}

interface PartialSnapshotCliJson {
  archive: { markdown: string; json: string };
  scopes: Array<{ scope: string; status: string; reason: string | null }>;
}

interface ApplyResultCliJson {
  ok: boolean;
  mutations: number;
  journalMutations: number;
  journalFile: string;
  skippedNoop: string[];
  failed: string[];
  executed: unknown[];
}

interface VerifyResultCliJson {
  exitCode: number;
  status: string;
  summary: { recoveredBytes: number; journalMutations: number; remainingObjects: number };
  residue: Array<{ location: string }>;
  exclusions: Array<{ ownership: string; location: string }>;
  incomplete: Array<{ scope: string; reason: string }>;
}

interface TransportPayloadJson {
  actions: Array<{ target: string }>;
}

interface PackageJsonShape {
  scripts: Record<string, string>;
}

function expectString(value: unknown, label: string): string {
  assert.ok(typeof value === "string", label);
  return value;
}

function expectNumber(value: unknown, label: string): number {
  assert.ok(typeof value === "number", label);
  return value;
}

function expectBoolean(value: unknown, label: string): boolean {
  assert.ok(typeof value === "boolean", label);
  return value;
}

function expectUnknownArray(value: unknown, label: string): readonly unknown[] {
  assert.ok(isUnknownArray(value), label);
  return value;
}

function expectStringArray(value: unknown, label: string): string[] {
  const result: string[] = [];
  for (const item of expectUnknownArray(value, label)) {
    result.push(expectString(item, label));
  }
  return result;
}

function assertSnapshotCliJson(value: unknown): asserts value is SnapshotCliJson {
  assert.ok(isRecord(value), "snapshot");
  expectString(value["installationId"], "installationId");
  const archive = value["archive"];
  assert.ok(isRecord(archive), "archive");
  expectString(archive["directory"], "archive.directory");
  expectString(archive["json"], "archive.json");
  expectString(archive["markdown"], "archive.markdown");
  for (const item of expectUnknownArray(value["assets"], "assets")) {
    assert.ok(isRecord(item), "asset");
    expectString(item["name"], "asset.name");
    expectString(item["ownership"], "asset.ownership");
    expectString(item["scope"], "asset.scope");
  }
  for (const item of expectUnknownArray(value["scopes"], "scopes")) {
    assert.ok(isRecord(item), "scope");
    expectString(item["scope"], "scope.scope");
    expectString(item["status"], "scope.status");
    const reason = item["reason"];
    assert.ok(reason === null || typeof reason === "string", "scope.reason");
  }
}

function parseSnapshotCli(text: string): SnapshotCliJson {
  const value: unknown = JSON.parse(text);
  assertSnapshotCliJson(value);
  return value;
}

function assertPartialSnapshotCli(value: unknown): asserts value is PartialSnapshotCliJson {
  assert.ok(isRecord(value), "partial snapshot");
  const archive = value["archive"];
  assert.ok(isRecord(archive), "partial archive");
  expectString(archive["markdown"], "archive.markdown");
  expectString(archive["json"], "archive.json");
  for (const item of expectUnknownArray(value["scopes"], "scopes")) {
    assert.ok(isRecord(item), "scope");
    expectString(item["scope"], "scope.scope");
    expectString(item["status"], "scope.status");
    const reason = item["reason"];
    assert.ok(reason === null || typeof reason === "string", "scope.reason");
  }
}

function parsePartialSnapshotCli(text: string): PartialSnapshotCliJson {
  const value: unknown = JSON.parse(text);
  assertPartialSnapshotCli(value);
  return value;
}

function assertApplyResultCli(value: unknown): asserts value is ApplyResultCliJson {
  assert.ok(isRecord(value), "apply result");
  expectBoolean(value["ok"], "ok");
  expectNumber(value["mutations"], "mutations");
  expectNumber(value["journalMutations"], "journalMutations");
  expectString(value["journalFile"], "journalFile");
  expectStringArray(value["skippedNoop"], "skippedNoop");
  expectStringArray(value["failed"], "failed");
  expectUnknownArray(value["executed"], "executed");
}

function parseApplyResultCli(text: string): ApplyResultCliJson {
  const value: unknown = JSON.parse(text);
  assertApplyResultCli(value);
  return value;
}

function assertVerifyResultCli(value: unknown): asserts value is VerifyResultCliJson {
  assert.ok(isRecord(value), "verify result");
  expectNumber(value["exitCode"], "exitCode");
  expectString(value["status"], "status");
  const summary = value["summary"];
  assert.ok(isRecord(summary), "summary");
  expectNumber(summary["recoveredBytes"], "summary.recoveredBytes");
  expectNumber(summary["journalMutations"], "summary.journalMutations");
  expectNumber(summary["remainingObjects"], "summary.remainingObjects");
  for (const item of expectUnknownArray(value["residue"], "residue")) {
    assert.ok(isRecord(item), "residue");
    expectString(item["location"], "residue.location");
  }
  for (const item of expectUnknownArray(value["exclusions"], "exclusions")) {
    assert.ok(isRecord(item), "exclusion");
    expectString(item["ownership"], "exclusion.ownership");
    expectString(item["location"], "exclusion.location");
  }
  for (const item of expectUnknownArray(value["incomplete"], "incomplete")) {
    assert.ok(isRecord(item), "incomplete");
    expectString(item["scope"], "incomplete.scope");
    expectString(item["reason"], "incomplete.reason");
  }
}

function parseVerifyResultCli(text: string): VerifyResultCliJson {
  const value: unknown = JSON.parse(text);
  assertVerifyResultCli(value);
  return value;
}

function assertTransportPayload(value: unknown): asserts value is TransportPayloadJson {
  assert.ok(isRecord(value), "payload");
  for (const item of expectUnknownArray(value["actions"], "actions")) {
    assert.ok(isRecord(item), "payload action");
    expectString(item["target"], "payload.target");
  }
}

function parseTransportPayload(text: string): TransportPayloadJson {
  const value: unknown = JSON.parse(text);
  assertTransportPayload(value);
  return value;
}

function assertPackageJson(value: unknown): asserts value is PackageJsonShape {
  assert.ok(isRecord(value), "package.json");
  const scripts = value["scripts"];
  assert.ok(isRecord(scripts), "scripts");
  for (const item of Object.values(scripts)) {
    assert.ok(typeof item === "string", "script value");
  }
}

function parsePackageJson(text: string): PackageJsonShape {
  const value: unknown = JSON.parse(text);
  assertPackageJson(value);
  return value;
}

function asset(
  input: Partial<InstallationAsset> &
    Pick<InstallationAsset, "id" | "kind" | "scope" | "name" | "location">,
): InstallationAsset {
  return {
    owner: "faishal",
    ownership: "project-exclusive",
    function: `Fungsi ${input.name}`,
    consumers: "both",
    label: "inst-1",
    installationId: "inst-1",
    sizeBytes: 100,
    checksum: null,
    status: "active",
    state: "present",
    verification: "Diperiksa",
    cleanupAction: "Hapus saat proyek selesai",
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    lastUsedAt: null,
    lastVerifiedAt: "2026-12-31T00:00:00.000Z",
    ...input,
  };
}

interface FakeFileEntry {
  type: "file" | "directory" | "symlink";
  sizeBytes: number;
  target?: string;
  isMount?: boolean;
}

interface FakeDockerObject {
  id: string;
  name: string;
  labels: Record<string, string>;
  sizeBytes: number;
  inUseByOther: boolean;
}

const REMOTE_LAYOUT = {
  home: "/home/faishal",
  installRoot: "/home/faishal/.gemastik",
  bin: "/home/faishal/.gemastik/bin",
  releases: "/home/faishal/.gemastik/releases",
  current: "/home/faishal/.gemastik/current",
  config: "/home/faishal/.gemastik/config",
  secrets: "/home/faishal/.gemastik/secrets",
  secretsNightly: "/home/faishal/.gemastik/secrets/nightly",
  secretsPreview: "/home/faishal/.gemastik/secrets/preview",
  secretsTls: "/home/faishal/.gemastik/secrets/tls",
  state: "/home/faishal/.gemastik/state",
  runs: "/home/faishal/.gemastik/runs",
  images: "/home/faishal/.gemastik/images",
  cache: "/home/faishal/.gemastik/cache",
  logs: "/home/faishal/.gemastik/logs",
  backups: "/home/faishal/.gemastik/backups",
  systemdUser: "/home/faishal/.config/systemd/user",
  runtimeRoot: "/run/user/1004/gemastik",
  installationFile: "/home/faishal/.gemastik/state/installation.json",
  hostLockFile: "/home/faishal/.gemastik/state/host.lock",
  queueFile: "/home/faishal/.gemastik/state/preview/queue.sqlite3",
  laptopTls: "/home/faishal/.gemastik-preview/tls",
};

class FakeRemoteHost implements DecommissionHost {
  hostname = "ai-server";
  uid = 1004;
  user = "faishal";
  home = REMOTE_LAYOUT.home;
  runtimeDir = "/run/user/1004";
  layout = REMOTE_LAYOUT;
  files = new Map<string, FakeFileEntry>();
  installation: InstallationInventory | null = null;
  installationPresent = false;
  docker: Record<"containers" | "images" | "volumes" | "networks", FakeDockerObject[]> = {
    containers: [],
    images: [],
    volumes: [],
    networks: [],
  };
  aiPlane: Array<{
    id: string;
    path: string;
    labels: Record<string, string>;
    sizeBytes: number;
    inUseByOther: boolean;
  }> = [];
  units: Array<{ name: string; active: boolean }> = [];
  processes: Array<{ pid: number; name: string; user: string; command: string }> = [];
  vms: Array<{ name: string; pid: number | null; path: string | null }> = [];
  legacy: RemoteObservation["legacy"] = [];
  activeSlot = { locked: false, lockOwner: null as string | null, activeSessions: [] as string[] };
  maintenanceLock: { token: string; owner: string; runKey: string; planDigest: string } | null =
    null;
  unreachable = false;
  applyCalls: Array<{
    installationId: string;
    repository: string;
    actions: Array<{ id: string; kind: string; target: string; owner: string }>;
  }> = [];
  probeCalls = 0;
  deletedOrder: string[] = [];
  onApply:
    | ((request: {
        actions: Array<{ id: string; kind: string; target: string; owner: string }>;
      }) => void)
    | null = null;
  failKindOnce: string | null = null;

  addFile(filePath: string, sizeBytes = 100): void {
    this.files.set(filePath, { type: "file", sizeBytes });
  }
  addDir(dirPath: string): void {
    this.files.set(dirPath, { type: "directory", sizeBytes: 0 });
  }
  addSymlink(linkPath: string, target: string): void {
    this.files.set(linkPath, { type: "symlink", sizeBytes: 0, target });
  }
  addMounted(dirPath: string): void {
    this.files.set(dirPath, { type: "directory", sizeBytes: 0, isMount: true });
  }
  addUnit(name: string, active = true): void {
    this.units.push({ name, active });
    this.addFile(`${REMOTE_LAYOUT.systemdUser}/${name}`, 100);
  }

  async probe(_request: { scopes: string[]; now: string }): Promise<RemoteObservation> {
    await Promise.resolve();
    this.probeCalls += 1;
    if (this.unreachable)
      throw new Error("ssh: connect to host ai-server port 22: Connection refused");
    const entries: RemoteObservation["entries"] = [];
    const runtimeEntries: RemoteObservation["runtimeEntries"] = [];
    for (const [filePath, entry] of [...this.files.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (filePath === REMOTE_LAYOUT.installationFile) continue;
      if (filePath === REMOTE_LAYOUT.systemdUser) continue;
      const observed = {
        path: filePath,
        type: entry.type,
        sizeBytes: entry.sizeBytes,
        target: entry.target ?? null,
        root: filePath.startsWith(REMOTE_LAYOUT.installRoot) ? "gemastik" : "systemd",
        isMount: entry.isMount ?? false,
      };
      if (filePath.startsWith(REMOTE_LAYOUT.runtimeRoot)) runtimeEntries.push(observed);
      else if (!filePath.startsWith(REMOTE_LAYOUT.systemdUser)) entries.push(observed);
    }
    if (this.installationPresent && this.installation) {
      entries.push({
        path: REMOTE_LAYOUT.installationFile,
        type: "file",
        sizeBytes: JSON.stringify(this.installation).length,
        target: null,
        root: "gemastik",
        isMount: false,
      });
    }
    const systemdUnits = this.units.map((unit) => ({
      name: unit.name,
      path: `${REMOTE_LAYOUT.systemdUser}/${unit.name}`,
      active: unit.active,
    }));
    return {
      hostname: this.hostname,
      uid: this.uid,
      user: this.user,
      home: this.home,
      runtimeDir: this.runtimeDir,
      layout: this.layout,
      installationFilePresent: this.installationPresent,
      installation: this.installationPresent ? this.installation : null,
      installationError: null,
      entries,
      systemdUnits,
      runtimeEntries,
      processes: this.processes.map((proc) => ({ ...proc })),
      vms: this.vms.map((vm) => ({ ...vm })),
      legacy: this.legacy.map((item) => ({ ...item })),
      docker: {
        containers: this.docker.containers.map((item) => ({ ...item, labels: { ...item.labels } })),
        images: this.docker.images.map((item) => ({ ...item, labels: { ...item.labels } })),
        volumes: this.docker.volumes.map((item) => ({ ...item, labels: { ...item.labels } })),
        networks: this.docker.networks.map((item) => ({ ...item, labels: { ...item.labels } })),
      },
      aiPlane: this.aiPlane.map((item) => ({ ...item, labels: { ...item.labels } })),
      activeSlot: this.maintenanceLock
        ? {
            locked: true,
            lockOwner: this.maintenanceLock.owner,
            lockRunKey: this.maintenanceLock.runKey,
            lockMaintenance: true,
            activeSessions: [...this.activeSlot.activeSessions],
          }
        : {
            locked: this.activeSlot.locked,
            lockOwner: this.activeSlot.lockOwner,
            activeSessions: [...this.activeSlot.activeSessions],
          },
      errors: [],
    };
  }

  async apply(request: RemoteApplyRequest): Promise<RemoteApplyResult> {
    await Promise.resolve();
    if (this.unreachable) throw new Error("koneksi terputus");
    this.applyCalls.push(request);
    this.onApply?.(request);
    const maintenance = request.maintenance;
    if (maintenance) {
      const lock = this.maintenanceLock;
      const matches =
        lock !== null &&
        lock.token === maintenance.token &&
        lock.owner === maintenance.owner &&
        lock.runKey === maintenance.runKey;
      if (maintenance.action === "release") {
        if (lock === null) return { results: [], maintenance: { ok: true } };
        if (!matches) {
          return {
            results: [],
            maintenance: { ok: false, error: "Token pemeliharaan tidak cocok" },
          };
        }
        this.maintenanceLock = null;
        return { results: [], maintenance: { ok: true } };
      }
      if (maintenance.action === "acquire") {
        if (lock !== null && !matches) {
          return {
            results: [],
            maintenance: { ok: false, error: "Kunci host sedang dipegang proses lain" },
          };
        }
        this.maintenanceLock = {
          token: maintenance.token,
          owner: maintenance.owner,
          runKey: maintenance.runKey,
          planDigest: maintenance.planDigest,
        };
        return { results: [], maintenance: { ok: true } };
      }
      if (!matches) {
        const error = "Token atau identitas pemeliharaan tidak cocok";
        if (maintenance.action === "verify") {
          return {
            results: request.actions.map((action) => ({
              id: action.id,
              status: "failed" as const,
              changed: false,
              error,
            })),
            maintenance: { ok: false, error },
          };
        }
        return { results: [], maintenance: { ok: false, error } };
      }
      if (maintenance.action === "renew") {
        return { results: [], maintenance: { ok: true } };
      }
    }
    if (this.failKindOnce && request.actions[0]?.kind === this.failKindOnce) {
      this.failKindOnce = null;
      throw new Error("koneksi terputus saat eksekusi");
    }
    const results = request.actions.map((action) => {
      if (action.kind === "stop-disable-unit") {
        const unit = this.units.find((item) => item.name === action.target);
        if (!unit) return { id: action.id, status: "noop" as const, changed: false };
        const changed = unit.active;
        unit.active = false;
        return { id: action.id, status: changed ? ("ok" as const) : ("noop" as const), changed };
      }
      if (action.kind === "stop-process") {
        const pid = Number(action.target.replace("/proc/", ""));
        const index = this.processes.findIndex((proc) => proc.pid === pid);
        if (index < 0) return { id: action.id, status: "noop" as const, changed: false };
        this.processes.splice(index, 1);
        return { id: action.id, status: "ok" as const, changed: true };
      }
      if (
        action.kind === "remove-path" ||
        action.kind === "remove-symlink" ||
        action.kind === "stop-vm"
      ) {
        if (action.target === REMOTE_LAYOUT.installationFile) {
          if (!this.installationPresent) {
            return { id: action.id, status: "noop" as const, changed: false };
          }
          this.installationPresent = false;
          this.installation = null;
          this.deletedOrder.push(action.target);
          return { id: action.id, status: "ok" as const, changed: true };
        }
        if (!action.target.startsWith("/")) {
          return {
            id: action.id,
            status: "failed" as const,
            changed: false,
            error: "target tidak absolut",
          };
        }
        if (action.target.split("/").includes("..")) {
          return { id: action.id, status: "failed" as const, changed: false, error: "traversal" };
        }
        const roots = [
          this.layout.installRoot,
          this.layout.systemdUser,
          this.layout.runtimeRoot,
          this.layout.cache,
        ];
        const inside =
          action.target.startsWith(`${this.layout.installRoot}/`) ||
          action.target.startsWith(`${this.layout.systemdUser}/`) ||
          action.target.startsWith(`${this.layout.runtimeRoot}/`) ||
          action.target === this.layout.cache ||
          action.target.startsWith(`${this.layout.cache}/`);
        if (!inside) {
          return {
            id: action.id,
            status: "failed" as const,
            changed: false,
            error: `di luar root ${roots.join(",")}`,
          };
        }
        if (action.target.startsWith(`${REMOTE_LAYOUT.systemdUser}/`)) {
          const unitName = action.target.slice(`${REMOTE_LAYOUT.systemdUser}/`.length);
          this.units = this.units.filter((unit) => unit.name !== unitName);
        }
        const entry = this.files.get(action.target);
        if (!entry) return { id: action.id, status: "noop" as const, changed: false };
        if (action.kind === "remove-symlink") {
          if (entry.type !== "symlink") {
            return {
              id: action.id,
              status: "failed" as const,
              changed: false,
              error: "bukan symlink",
            };
          }
          this.files.delete(action.target);
          this.deletedOrder.push(action.target);
          return { id: action.id, status: "ok" as const, changed: true };
        }
        this.aiPlane = this.aiPlane.filter((item) => item.path !== action.target);
        if (entry.type === "symlink") {
          return { id: action.id, status: "failed" as const, changed: false, error: "symlink" };
        }
        if (entry.isMount) {
          return { id: action.id, status: "failed" as const, changed: false, error: "mount" };
        }
        const prefix = `${action.target}/`;
        for (const key of [...this.files.keys()]) {
          if (key === action.target || key.startsWith(prefix)) this.files.delete(key);
        }
        this.deletedOrder.push(action.target);
        return { id: action.id, status: "ok" as const, changed: true };
      }
      if (action.kind.startsWith("docker-remove-")) {
        const resource =
          action.kind === "docker-remove-container"
            ? "containers"
            : action.kind === "docker-remove-image"
              ? "images"
              : action.kind === "docker-remove-volume"
                ? "volumes"
                : "networks";
        const list = this.docker[resource];
        const index = list.findIndex((item) => item.id === action.target);
        if (index < 0) return { id: action.id, status: "noop" as const, changed: false };
        const object = list[index];
        if (object === undefined) {
          return { id: action.id, status: "noop" as const, changed: false };
        }
        if (
          object.labels["gemastik.repository"] !== request.repository ||
          object.labels["gemastik.installationId"] !== request.installationId
        ) {
          return {
            id: action.id,
            status: "failed" as const,
            changed: false,
            error: "label tidak cocok",
          };
        }
        if (object.labels["gemastik.ownership"] === "shared" || object.inUseByOther) {
          return {
            id: action.id,
            status: "failed" as const,
            changed: false,
            error: "objek bersama",
          };
        }
        list.splice(index, 1);
        this.deletedOrder.push(`${action.kind}:${action.target}`);
        return { id: action.id, status: "ok" as const, changed: true };
      }
      return {
        id: action.id,
        status: "failed" as const,
        changed: false,
        error: `jenis aksi tidak didukung: ${action.kind}`,
      };
    });
    return {
      results,
      ...(maintenance?.action === "verify" ? { maintenance: { ok: true } } : {}),
    };
  }
}

interface FakeGithubState {
  environments: string[];
  artifacts: Array<{ id: number; name: string; size_in_bytes: number }>;
  caches: Array<{ id: number; key: string; size_in_bytes: number }>;
  secrets: string[];
  variables: string[];
  runners: Array<{ id: number; name: string; labels: Array<{ name: string }> }>;
  deployments: Array<{ id: number; environment: { name: string } }>;
}

class FakeGh implements CommandRunner {
  unavailable = false;
  calls: string[] = [];
  state: FakeGithubState = {
    environments: ["preview-pr-12", "production"],
    artifacts: [{ id: 501, name: "build-artifact", size_in_bytes: 1234 }],
    caches: [{ id: 601, key: "npm-cache", size_in_bytes: 4321 }],
    secrets: ["GEMASTIK_PREVIEW_APP_KEY", "SHARED_ORG_SECRET"],
    variables: ["GEMASTIK_STAGING_URL", "ORG_SHARED_VAR"],
    runners: [
      { id: 701, name: "gemastik-runner", labels: [{ name: "gemastik" }] },
      { id: 702, name: "shared-runner", labels: [{ name: "linux" }] },
    ],
    deployments: [{ id: 801, environment: { name: "preview-pr-12" } }],
  };

  async run(command: string, args: readonly string[]): Promise<CommandResult> {
    await Promise.resolve();
    if (command !== "gh") {
      return { code: 1, stdout: "", stderr: `perintah tidak dikenal: ${command}` };
    }
    this.calls.push(args.join(" "));
    if (this.unavailable) {
      return { code: 1, stdout: "", stderr: "gh: auth gagal, silakan login" };
    }
    const joined = args.join(" ");
    const ok = (value: unknown): CommandResult => ({
      code: 0,
      stdout: JSON.stringify(value),
      stderr: "",
    });
    if (joined === `api repos/${REPOSITORY}`) {
      return ok({ id: REPOSITORY_ID, full_name: REPOSITORY });
    }
    if (joined === `api repos/${ACCEPTANCE_REPOSITORY}`) {
      return ok({ id: 999001, full_name: ACCEPTANCE_REPOSITORY });
    }
    if (joined.startsWith(`api repos/${ACCEPTANCE_REPOSITORY}/`)) {
      if (joined.includes("/environments")) return ok({ environments: [] });
      if (joined.includes("/artifacts")) return ok({ artifacts: [] });
      if (joined.includes("/caches")) return ok({ actions_caches: [] });
      if (joined.includes("/runners")) return ok({ runners: [] });
      if (joined.includes("/deployments")) return ok([]);
    }
    if (
      joined === `secret list --repo ${ACCEPTANCE_REPOSITORY} --json name` ||
      joined === `variable list --repo ${ACCEPTANCE_REPOSITORY} --json name`
    ) {
      return ok([]);
    }
    if (joined === `api repos/${REPOSITORY}/environments?per_page=100`) {
      return ok({ environments: this.state.environments.map((name) => ({ name })) });
    }
    if (joined === `api repos/${REPOSITORY}/actions/artifacts?per_page=100`) {
      return ok({ artifacts: this.state.artifacts });
    }
    if (joined === `api repos/${REPOSITORY}/actions/caches?per_page=100`) {
      return ok({ actions_caches: this.state.caches });
    }
    if (joined === `secret list --repo ${REPOSITORY} --json name`) {
      return ok(this.state.secrets.map((name) => ({ name })));
    }
    if (joined === `variable list --repo ${REPOSITORY} --json name`) {
      return ok(this.state.variables.map((name) => ({ name })));
    }
    if (joined === `api repos/${REPOSITORY}/actions/runners`) {
      return ok({ runners: this.state.runners });
    }
    if (joined === `api repos/${REPOSITORY}/deployments?per_page=100`) {
      return ok(this.state.deployments);
    }
    if (args[0] === "api" && args[1] === "-X" && args[2] === "DELETE") {
      const endpoint = args[3] ?? "";
      if (endpoint.startsWith(`repos/${REPOSITORY}/environments/`)) {
        const name = decodeURIComponent(endpoint.slice(`repos/${REPOSITORY}/environments/`.length));
        this.state.environments = this.state.environments.filter((item) => item !== name);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (endpoint.startsWith(`repos/${REPOSITORY}/actions/artifacts/`)) {
        const id = Number(endpoint.split("/").pop());
        this.state.artifacts = this.state.artifacts.filter((item) => item.id !== id);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (endpoint.startsWith(`repos/${REPOSITORY}/actions/caches/`)) {
        const id = Number(endpoint.split("/").pop());
        this.state.caches = this.state.caches.filter((item) => item.id !== id);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (endpoint.startsWith(`repos/${REPOSITORY}/actions/runners/`)) {
        const id = Number(endpoint.split("/").pop());
        this.state.runners = this.state.runners.filter((item) => item.id !== id);
        return { code: 0, stdout: "", stderr: "" };
      }
    }
    if (
      args[0] === "api" &&
      args[1] === "-X" &&
      args[2] === "POST" &&
      args[3]?.includes("/deployments/")
    ) {
      const match = /\/deployments\/([^/]+)\/statuses/.exec(args[3]);
      if (match?.[1]) {
        const id = Number(match[1]);
        this.state.deployments = this.state.deployments.filter((item) => item.id !== id);
        return { code: 0, stdout: "", stderr: "" };
      }
    }
    if (args[0] === "secret" && args[1] === "delete") {
      const name = args[2] ?? "";
      this.state.secrets = this.state.secrets.filter((item) => item !== name);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "variable" && args[1] === "delete") {
      const name = args[2] ?? "";
      this.state.variables = this.state.variables.filter((item) => item !== name);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `endpoint tidak dikenal: ${joined}` };
  }
}

interface Fixture {
  root: string;
  home: string;
  layout: HostLayout;
  repoRoot: string;
  host: FakeRemoteHost;
  gh: FakeGh;
  inventory: InstallationInventory;
}

function remoteDockerObject(
  id: string,
  name: string,
  labels: Record<string, string>,
  sizeBytes = 0,
): FakeDockerObject {
  const base = {
    "gemastik.repository": REPOSITORY,
    "gemastik.installationId": "inst-1",
    ...labels,
  };
  return { id, name, labels: base, sizeBytes, inUseByOther: false };
}

function createFixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), "gemastik-decommission-"));
  const home = path.join(root, "home");
  const repoRoot = path.join(root, "repo");
  mkdirSync(repoRoot, { recursive: true });
  const layout = resolveHostLayout({
    home,
    xdgRuntimeDir: path.join(root, "run-user"),
    xdgConfigHome: path.join(home, ".config"),
    uid: 1004,
  });
  const host = new FakeRemoteHost();
  const gh = new FakeGh();

  host.addDir(REMOTE_LAYOUT.releases);
  host.addDir(`${REMOTE_LAYOUT.releases}/v1`);
  host.addFile(`${REMOTE_LAYOUT.releases}/v1/app.js`, 4096);
  host.addSymlink(REMOTE_LAYOUT.current, `${REMOTE_LAYOUT.releases}/v1`);
  host.addDir(REMOTE_LAYOUT.logs);
  host.addFile(`${REMOTE_LAYOUT.logs}/app.log`, 512);
  host.addDir(REMOTE_LAYOUT.cache);
  host.addFile(`${REMOTE_LAYOUT.cache}/shared-model`, 9000);
  host.addDir(`${REMOTE_LAYOUT.installRoot}/ai-plane`);
  host.addFile(`${REMOTE_LAYOUT.installRoot}/ai-plane/data.db`, 1024);
  host.addDir(`${REMOTE_LAYOUT.installRoot}/state`);
  host.addFile(REMOTE_LAYOUT.installationFile, 700);
  host.addFile(`${REMOTE_LAYOUT.runtimeRoot}/web.sock`, 0);
  host.addUnit("gemastik-supervisor.service");
  host.addUnit("gemastik-preview-proxy.service");

  host.legacy = [
    {
      id: "legacy:path:/opt/gemastik-ephemeral",
      kind: "path",
      path: "/opt/gemastik-ephemeral",
      exists: true,
      sizeBytes: 2048,
      owner: "administrator",
      detail: "Lokasi lama bagian 6; baca-saja",
    },
    {
      id: "legacy:unit:gemastik-ephemeral-egress.service",
      kind: "unit",
      path: "/etc/systemd/system/gemastik-ephemeral-egress.service",
      exists: true,
      sizeBytes: 0,
      owner: "administrator",
      detail: "Unit sistem lama bagian 6; baca-saja",
    },
    {
      id: "legacy:account:gemastik-sv",
      kind: "account",
      path: "account:gemastik-sv",
      exists: true,
      sizeBytes: 0,
      owner: "administrator",
      detail: "Akun layanan lama UID 1006; baca-saja",
    },
  ];

  host.docker.containers.push(
    remoteDockerObject("c1", "gemastik-app-1", {}, 1500),
    remoteDockerObject("c-other", "other-app", { "gemastik.installationId": "inst-lain" }, 0),
  );
  host.docker.volumes.push(
    remoteDockerObject("v1", "gemastik-db", {}, 500),
    remoteDockerObject(
      "vshared",
      "shared-cache",
      { "gemastik.ownership": "shared", "gemastik.consumers": "nightly" },
      8000,
    ),
  );
  host.docker.networks.push(remoteDockerObject("n1", "gemastik-net", {}, 0));
  host.docker.images.push(remoteDockerObject("img1", "gemastik-app:sha", {}, 2048));
  host.aiPlane = [
    {
      id: "ai-1",
      path: `${REMOTE_LAYOUT.installRoot}/ai-plane/data.db`,
      labels: {
        "gemastik.repository": REPOSITORY,
        "gemastik.installationId": "inst-1",
        "gemastik.component": "ai-plane",
      },
      sizeBytes: 1024,
      inUseByOther: false,
    },
    {
      id: "ai-shared",
      path: "/mnt/model-storage/shared-models",
      labels: {
        "gemastik.repository": REPOSITORY,
        "gemastik.installationId": "inst-1",
        "gemastik.ownership": "shared",
      },
      sizeBytes: 5000,
      inUseByOther: false,
    },
  ];

  const tlsFile = path.join(layout.laptopTls, "preview.crt");
  const tlsKey = path.join(layout.laptopTls, "preview.key");
  const cacheFile = path.join(home, ".gemastik-preview", "cache", "build.tmp");
  const caFile = path.join(home, ".local", "share", "mkcert", "rootCA.pem");
  const sourceFile = path.join(repoRoot, "src", "app.ts");
  const gitFile = path.join(repoRoot, ".git", "HEAD");
  for (const file of [tlsFile, tlsKey, cacheFile, caFile, sourceFile, gitFile]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `konten ${path.basename(file)}\n`);
  }

  const inventory: InstallationInventory = {
    schemaVersion: 1,
    installationId: "inst-1",
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    host: { hostname: "ai-server", uid: 1004, user: "faishal" },
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    releaseSha: "abc123def456",
    assets: [
      asset({
        id: "server-unit-supervisor",
        kind: "systemd-unit",
        scope: "server",
        name: "gemastik-supervisor.service",
        location: `${REMOTE_LAYOUT.systemdUser}/gemastik-supervisor.service`,
        sizeBytes: 100,
        cleanupAction: "Hentikan dan nonaktifkan unit",
      }),
      asset({
        id: "server-unit-proxy",
        kind: "systemd-unit",
        scope: "server",
        name: "gemastik-preview-proxy.service",
        location: `${REMOTE_LAYOUT.systemdUser}/gemastik-preview-proxy.service`,
        sizeBytes: 100,
        cleanupAction: "Hentikan dan nonaktifkan unit",
      }),
      asset({
        id: "server-unit-file-supervisor",
        kind: "file",
        scope: "server",
        name: "gemastik-supervisor.service",
        location: `${REMOTE_LAYOUT.systemdUser}/gemastik-supervisor.service`,
        sizeBytes: 100,
        cleanupAction: "Hapus berkas unit proyek",
      }),
      asset({
        id: "server-unit-file-proxy",
        kind: "file",
        scope: "server",
        name: "gemastik-preview-proxy.service",
        location: `${REMOTE_LAYOUT.systemdUser}/gemastik-preview-proxy.service`,
        sizeBytes: 100,
        cleanupAction: "Hapus berkas unit proyek",
      }),
      asset({
        id: "server-releases",
        kind: "directory",
        scope: "server",
        name: "releases/v1",
        location: `${REMOTE_LAYOUT.releases}/v1`,
        sizeBytes: 4096,
        cleanupAction: "Hapus rilis proyek",
      }),
      asset({
        id: "server-current",
        kind: "symlink",
        scope: "server",
        name: "current",
        location: REMOTE_LAYOUT.current,
        sizeBytes: 0,
        cleanupAction: "Lepaskan tautan aktif tanpa mengikuti target",
      }),
      asset({
        id: "server-log",
        kind: "file",
        scope: "server",
        name: "app.log",
        location: `${REMOTE_LAYOUT.logs}/app.log`,
        sizeBytes: 512,
        cleanupAction: "Hapus log proyek",
      }),
      asset({
        id: "server-inventory-file",
        kind: "inventory",
        scope: "server",
        name: "installation.json",
        location: REMOTE_LAYOUT.installationFile,
        sizeBytes: 700,
        cleanupAction: "Hapus inventaris server paling akhir",
      }),
      asset({
        id: "server-socket",
        kind: "socket",
        scope: "server",
        name: "web.sock",
        location: `${REMOTE_LAYOUT.runtimeRoot}/web.sock`,
        sizeBytes: 0,
        cleanupAction: "Hapus socket runtime proyek",
      }),
      asset({
        id: "server-shared-model",
        kind: "cache",
        scope: "server",
        name: "shared-model",
        location: `${REMOTE_LAYOUT.cache}/shared-model`,
        owner: "administrator",
        ownership: "shared",
        consumers: "nightly",
        sizeBytes: 9000,
        cleanupAction: "Pertahankan cache bersama",
      }),
      asset({
        id: "docker-container-c1",
        kind: "docker-container",
        scope: "docker",
        name: "gemastik-app-1",
        location: "docker:container:c1",
        sizeBytes: 1500,
        cleanupAction: "Hapus container berlabel instalasi",
      }),
      asset({
        id: "docker-volume-v1",
        kind: "docker-volume",
        scope: "docker",
        name: "gemastik-db",
        location: "docker:volume:v1",
        sizeBytes: 500,
        cleanupAction: "Hapus volume berlabel instalasi",
      }),
      asset({
        id: "docker-network-n1",
        kind: "docker-network",
        scope: "docker",
        name: "gemastik-net",
        location: "docker:network:n1",
        sizeBytes: 0,
        cleanupAction: "Hapus jaringan berlabel instalasi",
      }),
      asset({
        id: "docker-image-img1",
        kind: "docker-image",
        scope: "docker",
        name: "gemastik-app:sha",
        location: "docker:image:img1",
        sizeBytes: 2048,
        cleanupAction: "Hapus image berlabel instalasi",
      }),
      asset({
        id: "ai-plane-data",
        kind: "ai-plane-data",
        scope: "ai-plane",
        name: "ai-plane-data.db",
        location: `${REMOTE_LAYOUT.installRoot}/ai-plane/data.db`,
        sizeBytes: 1024,
        cleanupAction: "Hapus data AI Plane proyek",
      }),
      asset({
        id: "laptop-tls-cert",
        kind: "tls-file",
        scope: "laptop",
        name: "preview.crt",
        location: tlsFile,
        consumers: "preview",
        sizeBytes: 50,
        cleanupAction: "Hapus sertifikat proyek",
      }),
      asset({
        id: "laptop-tls-key",
        kind: "tls-file",
        scope: "laptop",
        name: "preview.key",
        location: tlsKey,
        consumers: "preview",
        sizeBytes: 50,
        cleanupAction: "Hapus kunci TLS proyek",
      }),
      asset({
        id: "laptop-cache",
        kind: "cache",
        scope: "laptop",
        name: "build.tmp",
        location: cacheFile,
        sizeBytes: 60,
        cleanupAction: "Hapus cache build proyek",
      }),
      asset({
        id: "laptop-shared-ca",
        kind: "certificate-authority",
        scope: "laptop",
        name: "mkcert rootCA",
        location: caFile,
        owner: "faishal",
        ownership: "shared",
        consumers: "none",
        sizeBytes: 100,
        cleanupAction: "Pertahankan CA utama mkcert",
      }),
    ],
  };
  host.installation = inventory;
  host.installationPresent = true;

  return { root, home, layout, repoRoot, host, gh, inventory };
}

function cleanupFixture(fixture: Fixture): void {
  rmSync(fixture.root, { recursive: true, force: true });
}

interface CliRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(
  fixture: Fixture,
  args: readonly string[],
  options: { now?: Date | undefined; host?: DecommissionHost | undefined } = {},
): Promise<CliRunResult> {
  let stdout = "";
  let stderr = "";
  const currentNow = options.now ?? FIXED_NOW;
  const code = await runDecommissionCli(args, {
    hostImpl: options.host ?? fixture.host,
    runner: fixture.gh,
    layout: fixture.layout,
    now: () => currentNow,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    cwd: fixture.repoRoot,
    repoRoot: fixture.repoRoot,
  });
  return { code, stdout, stderr };
}

async function createPlanForFixture(fixture: Fixture): Promise<DecommissionPlan> {
  const collected = await collectInventory({
    host: "ai-server",
    scopes: ["server", "system", "docker", "ai-plane", "laptop", "github"],
    layout: fixture.layout,
    hostImpl: fixture.host,
    runner: fixture.gh,
    now: () => FIXED_NOW,
    repoRoot: fixture.repoRoot,
  });
  return buildDecommissionPlan(collected, {
    host: "ai-server",
    scopes: ["server", "system", "docker", "ai-plane", "laptop", "github"],
    now: () => FIXED_NOW,
  });
}

function baseApplyOptions(
  fixture: Fixture,
  plan: DecommissionPlan,
  overrides: Partial<Parameters<typeof applyDecommission>[0]> = {},
): Parameters<typeof applyDecommission>[0] {
  return {
    plan,
    confirm: plan.installationId,
    confirmGithub: String(plan.repositoryId),
    confirmPersistentData: plan.installationId,
    host: plan.host,
    layout: fixture.layout,
    hostImpl: fixture.host,
    runner: fixture.gh,
    now: () => FIXED_NOW,
    repoRoot: fixture.repoRoot,
    ...overrides,
  };
}

void test("inventory default baca-saja, laporan lengkap, arsip absolut, dan scope terpisah", async () => {
  const fixture = createFixture();
  try {
    const reportDir = path.join(fixture.root, "report");
    const result = await runCli(fixture, [
      "inventory",
      "--host",
      "ai-server",
      "--scope",
      "all",
      "--report-dir",
      reportDir,
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(fixture.host.applyCalls.length, 0);
    assert.equal(fixture.host.probeCalls, 1);
    const snapshot = parseSnapshotCli(result.stdout);
    assert.equal(snapshot.installationId, "inst-1");
    assert.ok(path.isAbsolute(snapshot.archive.directory));
    assert.ok(snapshot.archive.directory.startsWith(fixture.layout.laptopReportsRoot));
    assert.ok(existsSync(path.join(reportDir, "latest.md")));
    assert.ok(existsSync(path.join(reportDir, "latest.json")));
    assert.ok(snapshot.assets.some((item) => item.ownership === "out-of-scope"));
    assert.ok(snapshot.assets.some((item) => item.scope === "github"));
    assert.ok(snapshot.assets.some((item) => item.scope === "laptop"));
    assert.ok(snapshot.scopes.every((item) => item.status === "complete"));
    const markdown = readFileSync(path.join(reportDir, "latest.md"), "utf8");
    assert.ok(markdown.includes("## Masih dipakai"));
    assert.ok(markdown.includes("/opt/gemastik-ephemeral"));
    assert.ok(markdown.includes(snapshot.archive.json));

    const laptopOnly = await runCli(fixture, [
      "inventory",
      "--scope",
      "laptop",
      "--report-dir",
      path.join(fixture.root, "report-laptop"),
    ]);
    assert.equal(laptopOnly.code, 0, laptopOnly.stderr);
    assert.equal(fixture.host.probeCalls, 1);
    const laptopSnapshot = parseSnapshotCli(
      readFileSync(path.join(fixture.root, "report-laptop", "latest.json"), "utf8"),
    );
    assert.deepEqual(
      laptopSnapshot.scopes.map((item) => item.scope),
      ["laptop"],
    );
    assert.ok(laptopSnapshot.assets.every((item) => item.scope === "laptop"));
    assert.equal(fixture.host.applyCalls.length, 0);

    assert.equal(parseCliArgs([]).command, "inventory");
    assert.deepEqual(parseCliArgs(["--scope", "server,laptop"]).scopes, ["server", "laptop"]);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("inventory: gh tidak tersedia -> belum lengkap, exit 2, partial tidak menimpa latest lengkap", async () => {
  const fixture = createFixture();
  try {
    const reportDir = path.join(fixture.root, "report");
    const complete = await runCli(fixture, [
      "inventory",
      "--scope",
      "all",
      "--report-dir",
      reportDir,
    ]);
    assert.equal(complete.code, 0, complete.stderr);
    const latestBefore = readFileSync(path.join(reportDir, "latest.md"), "utf8");
    fixture.gh.unavailable = true;
    const incomplete = await runCli(fixture, [
      "inventory",
      "--scope",
      "server,github",
      "--report-dir",
      reportDir,
      "--json",
    ]);
    assert.equal(incomplete.code, 2);
    const partialSnapshot = parsePartialSnapshotCli(incomplete.stdout);
    assert.equal(
      partialSnapshot.scopes.find((item) => item.scope === "github")?.status,
      "incomplete",
    );
    assert.ok(
      partialSnapshot.scopes
        .find((item) => item.scope === "github")
        ?.reason?.includes("GitHub tidak dapat diperiksa"),
    );
    assert.equal(readFileSync(path.join(reportDir, "latest.md"), "utf8"), latestBefore);
    assert.ok(
      readdirNames(reportDir).some((name) => name.endsWith(".partial.md")),
      "partial report harus ditulis bertanggal",
    );
    assert.ok(existsSync(partialSnapshot.archive.markdown));
    assert.ok(existsSync(partialSnapshot.archive.json));
    assert.equal(fixture.host.applyCalls.length, 0);
  } finally {
    cleanupFixture(fixture);
  }
});

function readdirNames(dir: string): string[] {
  return [...readdirSync(dir)];
}

void test("plan: simulasi murni tanpa mutasi, memuat alasan, ukuran, pemilik, dependensi, pengecualian", async () => {
  const fixture = createFixture();
  try {
    const planPath = path.join(fixture.root, "plan.json");
    const result = await runCli(fixture, [
      "plan",
      "--host",
      "ai-server",
      "--scope",
      "all",
      "--out",
      planPath,
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(fixture.host.applyCalls.length, 0);
    const plan = readPlanFile(planPath);
    assert.equal(plan.schemaVersion, 1);
    assert.equal(plan.installationId, "inst-1");
    assert.equal(plan.host, "ai-server");
    assert.equal(plan.repository, REPOSITORY);
    assert.equal(plan.repositoryId, REPOSITORY_ID);
    assert.deepEqual(plan.scopes, ["server", "system", "docker", "ai-plane", "laptop", "github"]);
    assert.equal(Date.parse(plan.expiresAt) - Date.parse(plan.createdAt), 24 * 60 * 60 * 1000);
    assert.match(plan.snapshotDigest, /^[0-9a-f]{64}$/);
    assert.match(plan.inventoryDigest, /^[0-9a-f]{64}$/);
    assert.ok(plan.actions.length > 0);
    for (const action of plan.actions) {
      assert.ok(action.id.length > 0);
      assert.ok(action.kind.length > 0);
      assert.ok(action.target.length > 0);
      assert.ok(action.owner.length > 0);
      assert.ok(action.reason.length > 0);
      assert.ok(action.estimatedBytes >= 0);
      assert.ok(Array.isArray(action.dependencies));
      assert.equal(action.requiresAdmin, false);
      assert.equal(action.excluded, false);
    }
    const kinds = plan.actions.map((action) => action.kind);
    assert.ok(kinds.includes("stop-disable-unit"));
    assert.ok(kinds.includes("remove-symlink"));
    assert.ok(kinds.includes("docker-remove-container"));
    assert.ok(kinds.includes("docker-remove-volume"));
    assert.ok(kinds.includes("docker-remove-image"));
    assert.ok(kinds.includes("github-remove-environment"));
    assert.ok(kinds.includes("github-remove-secret"));
    assert.ok(kinds.includes("github-remove-artifact"));
    assert.ok(kinds.includes("github-remove-cache"));
    assert.ok(kinds.includes("github-remove-runner"));
    assert.ok(kinds.includes("github-deactivate-deployment"));

    const targets = plan.actions.map((action) => action.target);
    assert.ok(!targets.some((target) => target.includes("shared-model")));
    assert.ok(!targets.includes("/opt/gemastik-ephemeral"));
    assert.ok(!targets.includes("vshared"));
    assert.ok(!targets.includes("production"));
    assert.ok(!targets.some((target) => target.includes("rootCA.pem")));
    assert.ok(!targets.some((target) => target.includes("shared-models")));
    assert.ok(!targets.some((target) => target.includes(".git")));
    assert.ok(!targets.some((target) => target.includes("src/app.ts")));

    const unitIndices = plan.actions
      .map((action, index) => (action.kind === "stop-disable-unit" ? index : -1))
      .filter((index) => index >= 0);
    const pathIndices = plan.actions
      .map((action, index) => (action.kind === "remove-path" ? index : -1))
      .filter((index) => index >= 0);
    assert.ok(Math.max(...unitIndices) < Math.min(...pathIndices));
    const containerIndex = plan.actions.findIndex(
      (action) => action.kind === "docker-remove-container",
    );
    const volumeIndex = plan.actions.findIndex((action) => action.kind === "docker-remove-volume");
    const imageIndex = plan.actions.findIndex((action) => action.kind === "docker-remove-image");
    assert.ok(containerIndex < volumeIndex);
    assert.ok(containerIndex < imageIndex);
    const containerId = plan.actions[containerIndex]?.id ?? "";
    assert.ok(plan.actions[volumeIndex]?.dependencies.includes(containerId));
    assert.ok(plan.actions[imageIndex]?.dependencies.includes(containerId));
    const finalInventory = plan.actions[plan.actions.length - 1];
    assert.ok(finalInventory);
    assert.equal(finalInventory.kind, "remove-path");
    assert.equal(finalInventory.target, REMOTE_LAYOUT.installationFile);
    assert.ok(finalInventory.dependencies.length > 0);

    assert.ok(plan.exclusions.some((item) => item.ownership === "shared"));
    assert.ok(
      plan.exclusions.some((item) => item.ownership === "out-of-scope" && item.requiresAdmin),
    );
    assert.ok(plan.exclusions.some((item) => item.kind === "legacy-unit" && item.requiresAdmin));
    assert.ok(plan.exclusions.some((item) => item.target.includes("vshared")));

    const rawPlan = readFileSync(planPath, "utf8");
    assert.ok(!/"command"|"shell"|"script"|"argv"/.test(rawPlan));
    assert.throws(
      () =>
        validateDecommissionPlan({
          ...plan,
          actions: [
            {
              ...plan.actions[0],
              command: "rm -rf /",
            },
            ...plan.actions.slice(1),
          ],
        }),
      /field perintah terlarang/,
    );
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply: alur penuh hanya menghapus eksklusif proyek, idempoten, journal tanpa secret, verify 0", async () => {
  const fixture = createFixture();
  try {
    const planPath = path.join(fixture.root, "plan.json");
    const planned = await runCli(fixture, ["plan", "--scope", "all", "--out", planPath]);
    assert.equal(planned.code, 0, planned.stderr);
    const journalFile = fixture.layout.journalFile("inst-1");
    let sawIntentBeforeMutation = false;
    fixture.host.onApply = () => {
      if (existsSync(journalFile)) {
        const content = readFileSync(journalFile, "utf8");
        if (content.includes('"phase":"intent"')) sawIntentBeforeMutation = true;
      }
    };

    const noApprovals = await runCli(fixture, ["apply", "--plan", planPath, "--confirm", "inst-1"]);
    assert.notEqual(noApprovals.code, 0);
    assert.match(noApprovals.stderr, /--confirm-github/);
    const onlyGithubApproved = await runCli(fixture, [
      "apply",
      "--plan",
      planPath,
      "--confirm",
      "inst-1",
      "--confirm-github",
      String(REPOSITORY_ID),
    ]);
    assert.notEqual(onlyGithubApproved.code, 0);
    assert.match(onlyGithubApproved.stderr, /--confirm-persistent-data/);
    assert.equal(fixture.host.deletedOrder.length, 0);
    const applied = await runCli(fixture, [
      "apply",
      "--plan",
      planPath,
      "--confirm",
      "inst-1",
      "--confirm-github",
      String(REPOSITORY_ID),
      "--confirm-persistent-data",
      "inst-1",
      "--json",
    ]);
    assert.equal(applied.code, 0, applied.stderr);
    const applyResult = parseApplyResultCli(applied.stdout);
    assert.equal(applyResult.ok, true);
    assert.equal(applyResult.failed.length, 0);
    assert.ok(applyResult.mutations > 0);
    assert.ok(sawIntentBeforeMutation, "niat harus ditulis ke journal sebelum mutasi");
    assert.equal(applyResult.journalFile, journalFile);

    assert.ok(!fixture.host.files.has(`${REMOTE_LAYOUT.releases}/v1`));
    assert.ok(!fixture.host.files.has(REMOTE_LAYOUT.current));
    assert.ok(!fixture.host.files.has(`${REMOTE_LAYOUT.logs}/app.log`));
    assert.ok(!fixture.host.files.has(`${REMOTE_LAYOUT.runtimeRoot}/web.sock`));
    assert.ok(!fixture.host.files.has(`${REMOTE_LAYOUT.installRoot}/ai-plane/data.db`));
    assert.equal(fixture.host.installationPresent, false);
    assert.deepEqual(
      fixture.host.docker.containers.map((item) => item.id),
      ["c-other"],
    );
    assert.deepEqual(
      fixture.host.docker.volumes.map((item) => item.id),
      ["vshared"],
    );
    assert.equal(fixture.host.docker.networks.length, 0);
    assert.equal(fixture.host.docker.images.length, 0);
    assert.equal(
      fixture.host.units.every((unit) => !unit.active),
      true,
    );
    assert.ok(!existsSync(path.join(fixture.home, ".gemastik-preview", "tls", "preview.crt")));
    assert.ok(!existsSync(path.join(fixture.home, ".gemastik-preview", "tls", "preview.key")));
    assert.ok(!existsSync(path.join(fixture.home, ".gemastik-preview", "cache", "build.tmp")));
    assert.equal(fixture.host.deletedOrder.at(-1), REMOTE_LAYOUT.installationFile);
    assert.ok(existsSync(journalFile));

    assert.ok(fixture.host.files.has(`${REMOTE_LAYOUT.cache}/shared-model`));
    assert.equal(fixture.host.docker.volumes[0]?.id, "vshared");
    assert.equal(fixture.host.docker.containers[0]?.id, "c-other");
    assert.equal(
      fixture.host.legacy.every((item) => item.exists),
      true,
    );
    assert.ok(fixture.host.aiPlane.some((item) => item.id === "ai-shared"));
    assert.deepEqual(fixture.gh.state.environments, ["production"]);
    assert.deepEqual(fixture.gh.state.secrets, ["SHARED_ORG_SECRET"]);
    assert.deepEqual(fixture.gh.state.variables, ["ORG_SHARED_VAR"]);
    assert.deepEqual(
      fixture.gh.state.runners.map((item) => item.id),
      [702],
    );
    assert.equal(fixture.gh.state.artifacts.length, 0);
    assert.equal(fixture.gh.state.caches.length, 0);
    assert.equal(fixture.gh.state.deployments.length, 0);
    assert.ok(existsSync(path.join(fixture.home, ".local", "share", "mkcert", "rootCA.pem")));
    assert.ok(existsSync(path.join(fixture.repoRoot, "src", "app.ts")));
    assert.ok(existsSync(path.join(fixture.repoRoot, ".git", "HEAD")));

    const journalText = readFileSync(journalFile, "utf8");
    assert.ok(!/token|password|private key|authorization|cookie/i.test(journalText));
    const journal = readJournal(fixture.layout, "inst-1");
    const intentIndex = journal.findIndex((entry) => entry.phase === "intent");
    const resultIndex = journal.findIndex((entry) => entry.phase === "result");
    assert.ok(intentIndex >= 0 && resultIndex > intentIndex);
    assert.equal(
      journal.filter((entry) => entry.phase === "result" && entry.changed === true).length,
      applyResult.journalMutations,
    );

    const verified = await runCli(fixture, ["verify", "--plan", planPath, "--json"]);
    assert.equal(verified.code, 0, `${verified.stdout}\n${verified.stderr}`);
    const verifyResult = parseVerifyResultCli(verified.stdout);
    assert.equal(verifyResult.status, "clean");
    assert.equal(verifyResult.exitCode, 0);
    assert.equal(verifyResult.residue.length, 0);
    assert.ok(verifyResult.summary.recoveredBytes > 0);
    assert.equal(verifyResult.summary.remainingObjects, 0);
    assert.equal(verifyResult.summary.journalMutations, applyResult.journalMutations);
    assert.ok(verifyResult.exclusions.some((item) => item.ownership === "shared"));
    assert.ok(verifyResult.exclusions.some((item) => item.ownership === "out-of-scope"));
    assert.equal(fixture.host.applyCalls.length > 0, true);

    const callsBefore = fixture.host.applyCalls.length;
    const journalLengthBefore = readJournal(fixture.layout, "inst-1").length;
    const rerun = await runCli(fixture, [
      "apply",
      "--plan",
      planPath,
      "--confirm",
      "inst-1",
      "--json",
    ]);
    assert.equal(rerun.code, 0, rerun.stderr);
    const rerunResult = parseApplyResultCli(rerun.stdout);
    assert.equal(rerunResult.ok, true);
    assert.equal(rerunResult.mutations, 0);
    assert.equal(rerunResult.journalMutations, applyResult.journalMutations);
    assert.equal(rerunResult.executed.length, 0);
    assert.equal(fixture.host.applyCalls.length, callsBefore);
    assert.equal(readJournal(fixture.layout, "inst-1").length, journalLengthBefore);
    const verifyRerun = await runCli(fixture, ["verify", "--plan", planPath]);
    assert.equal(verifyRerun.code, 0, verifyRerun.stderr);

    writeFileSync(path.join(fixture.home, ".gemastik-preview", "tls", "preview.crt"), "kembali");
    const reappeared = await runCli(fixture, ["verify", "--plan", planPath, "--json"]);
    assert.equal(reappeared.code, 1);
    const reappearResult = parseVerifyResultCli(reappeared.stdout);
    assert.equal(reappearResult.status, "failed");
    assert.ok(reappearResult.residue.some((item) => item.location.endsWith("preview.crt")));
    rmSync(path.join(fixture.home, ".gemastik-preview", "tls", "preview.crt"), { force: true });

    fixture.host.files.clear();
    fixture.host.docker = { containers: [], images: [], volumes: [], networks: [] };
    fixture.host.aiPlane = [];
    fixture.host.units = [];
    fixture.host.legacy = [];
    const emptyServer = await runCli(fixture, ["verify", "--plan", planPath, "--json"]);
    assert.equal(emptyServer.code, 0, emptyServer.stderr);

    fixture.host.unreachable = true;
    const unreachable = await runCli(fixture, ["verify", "--plan", planPath, "--json"]);
    assert.equal(unreachable.code, 2);
    const unreachableResult = parseVerifyResultCli(unreachable.stdout);
    assert.equal(unreachableResult.status, "incomplete");
    assert.ok(unreachableResult.incomplete.some((item) => item.scope === "server"));
  } finally {
    cleanupFixture(fixture);
  }
});

void test("inventaris dan decommission mengenali root cache kanonis di luar home", async () => {
  const fixture = createFixture();
  try {
    const canonical = "/mnt/model-storage/gemastik-1004/cache";
    fixture.host.layout = {
      ...fixture.host.layout,
      cache: canonical,
    };
    fixture.host.addDir(canonical);
    fixture.host.addFile(`${canonical}/models/reranker.bin`, 2048);
    fixture.inventory.assets.push(
      asset({
        id: "server-cache-root",
        kind: "directory",
        scope: "server",
        name: "cache",
        location: canonical,
        sizeBytes: 2048,
        cleanupAction: "hapus cache milik instalasi saat decommission",
      }),
    );
    fixture.host.installation = fixture.inventory;
    const plan = await createPlanForFixture(fixture);
    const cacheActions = plan.actions.filter(
      (action) => action.kind === "remove-path" && action.target === canonical,
    );
    assert.equal(cacheActions.length, 1);
    const applied = await applyDecommission(baseApplyOptions(fixture, plan));
    assert.equal(applied.ok, true);
    assert.equal(fixture.host.files.has(canonical), false);
    assert.equal(fixture.host.files.has(`${canonical}/models/reranker.bin`), false);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply menolak konfirmasi salah, rencana kedaluwarsa, host salah, target berubah, dan slot aktif", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { confirm: "inst-salah" })),
      /Konfirmasi/,
    );
    await assert.rejects(
      applyDecommission(
        baseApplyOptions(fixture, plan, { now: () => new Date("2027-01-02T12:00:00.000Z") }),
      ),
      /kedaluwarsa/,
    );
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { host: "host-lain" })),
      /Host rencana/,
    );
    await assert.rejects(
      applyDecommission(
        baseApplyOptions(fixture, {
          ...plan,
          account: { uid: 9999, user: "orang-lain" },
        }),
      ),
      /Akun host/,
    );
    assert.throws(
      () => validateDecommissionPlan({ ...plan, repositoryId: 42 }),
      /Repositori rencana/,
    );
    assert.equal(fixture.host.applyCalls.length, 0);

    const planTwo = await createPlanForFixture(fixture);
    fixture.host.processes.push({
      pid: 4242,
      name: "gemastik-worker",
      user: "faishal",
      command: "node /home/faishal/.gemastik/bin/worker.js",
    });
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, planTwo)),
      /Snapshot target berubah|Target baru/,
    );
    fixture.host.processes = [];
    assert.equal(fixture.host.applyCalls.length, 0);

    const planThree = await createPlanForFixture(fixture);
    const currentInstallation = fixture.host.installation;
    assert.ok(currentInstallation);
    fixture.host.installation = {
      ...currentInstallation,
      updatedAt: "2026-12-31T12:30:00.000Z",
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, planThree)),
      /Inventaris target berubah/,
    );
    fixture.host.installation = fixture.inventory;
    assert.equal(fixture.host.applyCalls.length, 0);

    fixture.host.activeSlot = { locked: true, lockOwner: "nightly:run-1", activeSessions: [] };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan)),
      /Slot atau sesi aktif/,
    );
    fixture.host.activeSlot = {
      locked: false,
      lockOwner: null,
      activeSessions: ["session:1:ready"],
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan)),
      /Slot atau sesi aktif/,
    );
    assert.equal(fixture.host.applyCalls.length, 0);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply menolak path keluar root, symlink keluar, mount asing, dan inventaris hilang", async () => {
  const fixture = createFixture();
  try {
    const basePlan = await createPlanForFixture(fixture);
    const firstBaseAction = basePlan.actions[0];
    assert.ok(firstBaseAction);
    const tampered = validateDecommissionPlan({
      ...basePlan,
      actions: [
        {
          ...firstBaseAction,
          id: "act-tamper",
          kind: "remove-path",
          target: "/etc/passwd",
          estimatedBytes: 10,
        },
        ...basePlan.actions.slice(1),
      ],
    });
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, tampered)),
      /Path keluar dari root|bukan aset proyek/,
    );
    assert.equal(fixture.host.applyCalls.length, 0);

    fixture.inventory.assets.push(
      asset({
        id: "server-escape",
        kind: "file",
        scope: "server",
        name: "secret.txt",
        location: `${REMOTE_LAYOUT.runs}/evil/secret.txt`,
        sizeBytes: 10,
      }),
    );
    fixture.host.installation = fixture.inventory;
    fixture.host.addSymlink(`${REMOTE_LAYOUT.runs}/evil`, "/tmp/di-luar");
    fixture.host.addFile(`${REMOTE_LAYOUT.runs}/evil/secret.txt`, 10);
    const escapePlan = await createPlanForFixture(fixture);
    await assert.rejects(applyDecommission(baseApplyOptions(fixture, escapePlan)), /symlink/i);
    assert.equal(fixture.host.applyCalls.length, 0);
    fixture.host.files.delete(`${REMOTE_LAYOUT.runs}/evil/secret.txt`);
    fixture.host.files.delete(`${REMOTE_LAYOUT.runs}/evil`);
    fixture.inventory.assets = fixture.inventory.assets.filter(
      (item) => item.id !== "server-escape",
    );
    fixture.host.installation = fixture.inventory;

    fixture.inventory.assets.push(
      asset({
        id: "server-mount",
        kind: "directory",
        scope: "server",
        name: "mounted",
        location: `${REMOTE_LAYOUT.runs}/mounted`,
        sizeBytes: 10,
      }),
    );
    fixture.host.installation = fixture.inventory;
    fixture.host.addMounted(`${REMOTE_LAYOUT.runs}/mounted`);
    const mountPlan = await createPlanForFixture(fixture);
    await assert.rejects(applyDecommission(baseApplyOptions(fixture, mountPlan)), /mount/i);
    assert.equal(fixture.host.applyCalls.length, 0);
    fixture.host.files.delete(`${REMOTE_LAYOUT.runs}/mounted`);
    fixture.inventory.assets = fixture.inventory.assets.filter(
      (item) => item.id !== "server-mount",
    );
    fixture.host.installation = fixture.inventory;

    const planBeforeLoss = await createPlanForFixture(fixture);
    fixture.host.installationPresent = false;
    fixture.host.installation = null;
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, planBeforeLoss)),
      /Inventaris instalasi hilang/,
    );
    assert.equal(fixture.host.applyCalls.length, 0);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply memakai salinan laptop saat inventaris server hilang, dan bisa lanjut dari journal setelah koneksi putus", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    saveLaptopInventoryCopy(fixture.layout, fixture.inventory);
    fixture.host.installationPresent = false;
    fixture.host.installation = null;
    const journalFile = fixture.layout.journalFile("inst-1");
    let sawIntent = false;
    fixture.host.onApply = () => {
      if (
        existsSync(journalFile) &&
        readFileSync(journalFile, "utf8").includes('"phase":"intent"')
      ) {
        sawIntent = true;
      }
    };
    fixture.host.failKindOnce = "docker-remove-container";
    const first = await applyDecommission(baseApplyOptions(fixture, plan));
    assert.equal(first.ok, false);
    assert.equal(first.failed.length, 1);
    assert.ok(first.mutations > 0);
    assert.equal(sawIntent, true);
    const journalAfterFail = readJournal(fixture.layout, "inst-1");
    assert.ok(
      journalAfterFail.some((entry) => entry.phase === "result" && entry.status === "failed"),
    );
    assert.ok(
      journalAfterFail.some(
        (entry) => entry.phase === "intent" && entry.kind === "docker-remove-container",
      ),
    );

    const second = await applyDecommission(baseApplyOptions(fixture, plan));
    assert.equal(second.ok, true);
    assert.equal(second.failed.length, 0);
    assert.ok(second.journalMutations > first.journalMutations);
    const journalFinal = readJournal(fixture.layout, "inst-1");
    assert.ok(
      journalFinal.some(
        (entry) =>
          entry.phase === "result" &&
          entry.kind === "docker-remove-container" &&
          entry.status === "ok",
      ),
    );
    const journalText = readFileSync(journalFile, "utf8");
    assert.ok(!/password|token|authorization|cookie|private key/i.test(journalText));

    const verifyResult = await verifyDecommission({
      plan,
      layout: fixture.layout,
      hostImpl: fixture.host,
      runner: fixture.gh,
      now: () => FIXED_NOW,
      repoRoot: fixture.repoRoot,
    });
    assert.equal(
      verifyResult.exitCode,
      0,
      JSON.stringify({ residue: verifyResult.residue, incomplete: verifyResult.incomplete }),
    );
  } finally {
    cleanupFixture(fixture);
  }
});

void test("verify: exit 1 bila residu masih ada sebelum apply, exit 2 bila gh gagal", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    const before = await verifyDecommission({
      plan,
      layout: fixture.layout,
      hostImpl: fixture.host,
      runner: fixture.gh,
      now: () => FIXED_NOW,
      repoRoot: fixture.repoRoot,
    });
    assert.equal(before.exitCode, 1);
    assert.equal(before.status, "failed");
    assert.ok(before.residue.length > 0);

    fixture.gh.unavailable = true;
    const ghPlan = await createPlanForFixture(fixture);
    const ghVerify = await verifyDecommission({
      plan: { ...ghPlan, scopes: ["github"] },
      layout: fixture.layout,
      hostImpl: fixture.host,
      runner: fixture.gh,
      now: () => FIXED_NOW,
      repoRoot: fixture.repoRoot,
    });
    assert.equal(ghVerify.exitCode, 2);
    assert.equal(ghVerify.status, "incomplete");
    assert.ok(ghVerify.incomplete.some((item) => item.scope === "github"));
  } finally {
    cleanupFixture(fixture);
  }
});

void test("transport remote memakai skrip Python tetap via stdin tanpa perintah dari plan", async () => {
  const fixture = createFixture();
  try {
    const scripts: string[] = [];
    const transport: RemoteTransport = {
      async execute(host, script) {
        assert.equal(host, "ai-server");
        scripts.push(script);
        if (script.includes("SCOPE_LIST")) {
          const observation = await fixture.host.probe({
            scopes: ["server"],
            now: FIXED_NOW.toISOString(),
          });
          return { code: 0, stdout: JSON.stringify(observation), stderr: "" };
        }
        return {
          code: 0,
          stdout: JSON.stringify({ results: [{ id: "act-1", status: "ok", changed: true }] }),
          stderr: "",
        };
      },
    };
    const remoteHost = createRemoteHost("ai-server", transport);
    const observation = await remoteHost.probe({
      scopes: ["server"],
      now: FIXED_NOW.toISOString(),
    });
    assert.equal(observation.hostname, "ai-server");
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0]?.includes("import base64, json"));
    assert.ok(scripts[0]?.includes("def scan_entries"));
    assert.ok(scripts[0]?.includes("systemctl"));
    const applyResult = await remoteHost.apply({
      installationId: "inst-1",
      repository: REPOSITORY,
      actions: [
        {
          id: "act-1",
          kind: "remove-path",
          target: "/home/faishal/.gemastik/logs/app.log",
          owner: "faishal",
        },
      ],
    });
    assert.equal(applyResult.results[0]?.status, "ok");
    assert.equal(scripts.length, 2);
    const applyScript = scripts[1] ?? "";
    assert.ok(applyScript.includes("def remove_path"));
    assert.ok(applyScript.includes("shutil.rmtree"));
    assert.ok(!applyScript.includes("shell=True"));
    assert.ok(!applyScript.includes("&&"));
    const payloadMatch = /b64decode\("([A-Za-z0-9+/=]+)"\)/.exec(applyScript);
    const payloadEncoded = payloadMatch?.[1];
    assert.ok(payloadEncoded);
    const payload = parseTransportPayload(Buffer.from(payloadEncoded, "base64").toString("utf8"));
    assert.equal(payload.actions[0]?.target, "/home/faishal/.gemastik/logs/app.log");
    assert.throws(() => createRemoteHost("ai-server; rm -rf /", transport), /Alias host/);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply fail-closed bila respons lock pemeliharaan hilang", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    const host: DecommissionHost = {
      probe: (request) => fixture.host.probe(request),
      apply: (request) => {
        if (request.maintenance) {
          return Promise.resolve({
            results: request.actions.map((action) => ({
              id: action.id,
              status: "failed" as const,
              changed: false,
              error: "respons hilang",
            })),
          });
        }
        return fixture.host.apply(request);
      },
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: host })),
      /Respons lock pemeliharaan tidak tersedia/,
    );
    assert.equal(fixture.host.files.has(`${REMOTE_LAYOUT.logs}/app.log`), true);
    assert.equal(fixture.host.deletedOrder.length, 0);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply tidak mengambil alih lock pemeliharaan milik token lain dan menolak apply paralel", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    const reportDir = fixture.layout.installationReportDir(plan.installationId);
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(
      path.join(reportDir, "maintenance-fence.json"),
      JSON.stringify({ token: "a".repeat(32) }),
    );
    fixture.host.maintenanceLock = {
      token: "b".repeat(32),
      owner: `decommission:${plan.installationId}`,
      runKey: `maintenance:${plan.installationId}`,
      planDigest: "c".repeat(64),
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan)),
      /Lock pemeliharaan gagal/,
    );
    assert.equal(fixture.host.maintenanceLock.token, "b".repeat(32));
    assert.equal(fixture.host.deletedOrder.length, 0);

    fixture.host.maintenanceLock = null;
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let entered = false;
    let notifyEntered: () => void = () => undefined;
    const enteredPromise = new Promise<void>((resolve) => {
      notifyEntered = resolve;
    });
    const slowHost: DecommissionHost = {
      probe: (request) => fixture.host.probe(request),
      apply: async (request) => {
        if (request.maintenance?.action === "acquire" && !entered) {
          entered = true;
          notifyEntered();
          await gate;
        }
        return fixture.host.apply(request);
      },
    };
    const first = applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: slowHost }));
    await enteredPromise;
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: slowHost })),
      /Apply lain/,
    );
    releaseGate();
    const result = await first;
    assert.equal(result.ok, true);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("resume journal all-noop melepas lock pemeliharaan milik sendiri", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    saveLaptopInventoryCopy(fixture.layout, fixture.inventory);
    let failReleaseOnce = true;
    const host: DecommissionHost = {
      probe: (request) => fixture.host.probe(request),
      apply: async (request) => {
        if (request.maintenance?.action === "release" && failReleaseOnce) {
          failReleaseOnce = false;
          throw new Error("koneksi terputus saat release");
        }
        return fixture.host.apply(request);
      },
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: host })),
      /koneksi terputus saat release/,
    );
    assert.equal(fixture.host.maintenanceLock?.token !== undefined, true);
    const journalBefore = readJournal(fixture.layout, plan.installationId);
    const resumed = await applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: host }));
    assert.equal(resumed.ok, true);
    assert.equal(resumed.mutations, 0);
    assert.equal(fixture.host.maintenanceLock, null);
    assert.equal(readJournal(fixture.layout, plan.installationId).length, journalBefore.length);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("apply melepas lock pemeliharaan bila slot muncul setelah akuisisi", async () => {
  const fixture = createFixture();
  try {
    const plan = await createPlanForFixture(fixture);
    const host: DecommissionHost = {
      probe: (request) => fixture.host.probe(request),
      apply: async (request) => {
        const response = await fixture.host.apply(request);
        if (request.maintenance?.action === "acquire") {
          fixture.host.activeSlot.activeSessions = ["preview:9:ready"];
        }
        return response;
      },
    };
    await assert.rejects(
      applyDecommission(baseApplyOptions(fixture, plan, { hostImpl: host })),
      /setelah pengambilan lock/,
    );
    assert.equal(fixture.host.maintenanceLock, null);
    assert.equal(fixture.host.deletedOrder.length, 0);
  } finally {
    cleanupFixture(fixture);
  }
});

void test("decommission tidak terhubung ke jalur cleanup preview/nightly", () => {
  const files = [
    "scripts/ephemeral-staging/preview-release-cleanup.ts",
    "scripts/ephemeral-staging/preview-supervisor.ts",
    "scripts/ephemeral-staging/broker-commands.ts",
  ];
  for (const file of files) {
    const content = readFileSync(file, "utf8").toLowerCase();
    assert.ok(!content.includes("decommission"), file);
    assert.ok(!content.includes("infra:decommission"), file);
  }
  const packageJson = parsePackageJson(readFileSync("package.json", "utf8"));
  assert.equal(
    packageJson.scripts["infra:decommission"],
    "node scripts/ephemeral-staging/decommission.ts",
  );
});
